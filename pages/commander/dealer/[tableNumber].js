/**
 * Dealer Tablet - Complete Table Management
 * /commander/dealer/[tableNumber]
 * 
 * Flow:
 * 1. Dealer taps empty seat → QR scanner opens
 * 2. Scan player's member QR code (CMD-xxxx-xxxxxxxx)
 * 3. System checks: active membership + time balance on account
 * 4. If valid → player seated, countdown timer starts
 * 5. All seated players show live countdown timers
 * 6. Low time warnings (< 15 min = yellow, < 5 min = red pulse)
 * 7. Dealer can add time, request floor, track hands
 * 
 * Designed for tablet mounted at dealer position
 */
import { isToolOn } from '../../../src/lib/commander/tournamentToolSwitches';
import { tabletRoomStyle } from '../../../src/lib/commander/tabletBackground';
import { sameCashSitting } from '../../../src/lib/commander/tabletPlayerIdentity';
import { saveCashChipCount } from '../../../src/lib/commander/saveCashChipCount';
import { tabletTheme } from '../../../src/lib/commander/tabletTheme';
import { tabletTournamentTitle } from '../../../src/lib/commander/tabletTournamentTitle';
import TabletFeltIdentity from '../../../src/components/commander/tablets/TabletFeltIdentity';
import TabletFeederPanel from '../../../src/components/commander/tablets/TabletFeederPanel';
import CashChipCountEditor from '../../../src/components/commander/tablets/CashChipCountEditor';
import MysteryKnockoutPicker, { isMysteryBounty } from '../../../src/components/commander/tablets/MysteryKnockoutPicker';
import TabletClockDial, { useTabletClockFeedback } from '../../../src/components/commander/tablets/TabletClockDial';
import TabletFeedbackControls from '../../../src/components/commander/tablets/TabletFeedbackControls';
import { TabletActionIcon } from '../../../src/components/commander/tablets/TabletActionIcon';
import { tabletControlFeedback, tabletFeedback } from '../../../src/lib/commander/tabletFeedback';
import useTabletPlayerPress from '../../../src/hooks/useTabletPlayerPress';
import useTabletCountdown from '../../../src/hooks/useTabletCountdown';
import { CallClock, CashAlerts, DealerTournamentStatusBanner, TournamentClockButton } from '../../../src/components/commander/tablets/DealerTools';
import SeatPortrait from '../../../src/components/commander/tablets/SeatPortrait';
import { computeSeatPositions } from '../../../src/components/commander/tablets/landscapeSeats';
import ClubArenaTableFelt, { clubArenaRoomStyle } from '../../../src/components/commander/shared/ClubArenaTable';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
const MysteryChestOverlay = dynamic(() => import('../../../src/components/commander/MysteryChestOverlay'), { ssr: false });
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import { AlertTriangle, Coffee, Hash, Loader2, RefreshCw, UserX, Bell, RotateCcw, ScanLine, Camera, X, CheckCircle2, Shield, ShieldOff, Timer, Plus, DollarSign, AlertCircle, User, Power, Lock, Unlock, Trophy, ArrowRightLeft, Coins, Users, Pause, Play, UtensilsCrossed, Sparkles, Clock, Nfc, Hand, Radio, Wifi, WifiOff, MessageSquare, Delete, Printer } from 'lucide-react';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import { startNfcScan, isWebNfcSupported } from '../../../src/lib/commander/nfcReader';
import {
  CASH_SCAN_HINT, TOURNAMENT_SCAN_HINT, autoSubmitSeatCode, cameraFailureText, focusScanField,
  hardwareSeatScan, isTournamentReceiptCode, seatScanCode,
} from '../../../src/lib/commander/seatScanInput';
import {
  HARDWARE_SCAN_EVENT,
  attachWindowHardwareWedge,
  classifyHardwareScan,
  isMemberCardScan,
  isStaffBadgeScan,
} from '../../../src/lib/commander/hardwareWedge';
import {
  getPreferredTabletCameraFacing,
  setPreferredTabletCameraFacing,
} from '../../../src/lib/commander/scanFeedback';
import {
  acquireTabletCameraStream,
  computeAdaptiveScanDelayMs,
  formatCameraError,
} from '../../../src/lib/commander/cameraErrors';
import { supabase } from '../../../src/lib/supabase';
import {
  extractLocalDeviceId,
  matchesDeviceRevokePayload,
  matchesFleetPowerPayload,
  subscribeTableSync,
} from '../../../src/lib/commander/tabletBroadcastClient';
import useClubBranding from '../../../src/lib/commander/useClubBranding';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffSession, getVenueId } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { DEALER_REQUESTS, OPEN_REQUESTS } from '../../../src/lib/commander/dealerRequests';
import { cashClockUrgent } from '../../../src/lib/commander/cashClockUrgent';
import { floorOperationKey, finishFloorOperation } from '../../../src/lib/commander/floorOperationKey';
import { resilientWrite } from '../../../src/lib/commander/resilientWrite';
import PageHelp from '../../../src/components/commander/shared/PageHelp';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { SatinButton, SatinDialog, useDialogFocus } from '../../../src/components/commander/shared/Satin';
import TabletStatusStrip, { getTabletCopy, readStoredTabletLang, writeStoredTabletLang } from '../../../src/components/commander/tablets/TabletStatusStrip';
import {
  TABLET_QUEUE_CHANGE_EVENT,
  clearTabletOfflineQueue,
  createTabletIdempotencyKey,
  enqueueTabletAction,
  flushTabletOfflineQueue,
  getPendingTabletActions,
  getPendingVerifyEntryIds,
  isTabletNetworkError,
} from '../../../src/lib/commander/tabletOfflineQueue';
import { useTabletKioskGuard } from '../../../src/lib/commander/tabletKioskGuard';
import { apiData, asArray, apiError } from '../../../src/lib/commander/apiShape';
import useEscapeToClose from '../../../src/hooks/useEscapeToClose';
import { PIN_PAD_KEYS, usePinPadKeys } from '../../../src/lib/commander/usePinPadKeys';
import RoomAnnouncementBanner from '../../../src/components/commander/shared/RoomAnnouncementBanner';
import { clearDeviceCredential, getDeviceCredential, pairDevice, storeDeviceCredential } from '../../../src/lib/commander/deviceCredentialClient';
import {
  useTabletBatteryTelemetry,
  useTabletPingAlert,
  useTabletRevocationGuard,
  useScreenWakeLock,
  useTabletOnlineStatus,
  appendBatteryQueryParams,
  buildBatteryHeaders,
  createGuardedTabletFetch,
} from '../../../src/lib/commander/tabletDeviceHooks';
import {
  appendTelemetryQueryParams,
  buildTelemetryHeaders,
  collectTabletTelemetry,
} from '../../../src/lib/commander/tabletTelemetry';
import {
  normalizeShotClockConfig,
  computeTableBreakingOrder,
  formatTournamentCurrency,
  computeColorUpRaceOff,
} from '../../../src/lib/commander/tournamentAnalytics';
import {
  buildFloorDispatchTicket,
  evaluatePlayerPenaltyState,
  computeMixedGameRotationState,
  reconcileBreakChipCounts,
  evaluateTagTeamRosterState,
} from '../../../src/lib/commander/tournamentOperationsWave5';

const GlobalFloorCallOverlay = dynamic(
  () => import('../../../src/components/commander/shared/GlobalFloorCallOverlay'),
  { ssr: false }
);
const TabletBatchVerifyModal = dynamic(
  () => import('../../../src/components/commander/tablets/TabletWave3Overlays').then((m) => m.TabletBatchVerifyModal),
  { ssr: false }
);
const DealerChipCountModal = dynamic(
  () => import('../../../src/components/commander/tablets/TabletWave3Overlays').then((m) => m.DealerChipCountModal),
  { ssr: false }
);
const TabletAuditDrawer = dynamic(
  () => import('../../../src/components/commander/tablets/TabletWave3Overlays').then((m) => m.TabletAuditDrawer),
  { ssr: false }
);
const ActiveFreerollTicker = dynamic(
  () => import('../../../src/components/commander/freerolls/ActiveFreerollTicker'),
  { ssr: false }
);
const ChipRaceWizardDialog = dynamic(
  () => import('../../../src/components/commander/tablets/TabletWave5Drawer').then((m) => m.ChipRaceWizardDialog),
  { ssr: false }
);
import { computeCutoffCountdownAlert } from '../../../src/lib/commander/freerollBilingual';

const TIER_COLORS = { standard: '#BDD0E2', gold: '#1054AE', platinum: '#A9BDD1', vip: '#1054AE' };

const SEAT_TIMER_PRESETS = [
  { kind: 'tmw', label: 'Away / TMW (15m)', shortLabel: 'TMW', durationSec: 900 },
  { kind: 'meal_45', label: 'Meal Lock (45m)', shortLabel: 'Meal 45m', durationSec: 2700 },
  { kind: 'meal_60', label: 'Meal Lock (60m)', shortLabel: 'Meal 60m', durationSec: 3600 },
];

const TABLE_HOUSE_RULE_CHIPS = [
  { key: 'straddle', label: 'Straddle' },
  { key: 'bomb_pots', label: 'Bomb Pots' },
  { key: 'run_it_twice', label: 'Run It Twice' },
  { key: 'kill_pot', label: 'Kill Pot' },
  { key: 'no_chop', label: 'No Chop' },
];

function formatCountdown(seconds) {
  if (seconds === null || seconds === undefined) return '--:--';
  if (seconds <= 0) return '0:00';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

// Commander APIs answer with either { error: 'text' } or { error: { code, message } }.
// Reading the body regardless of status keeps the server's real message (rebuy
// period closed, seat occupied, add-on already taken) instead of a generic
// "network error" the dealer cannot act on.
async function readJson(res) {
  try { return await res.json(); } catch (e) { return null; }
}
function apiMessage(json, fallback) {
  const e = json && json.error;
  if (!e) return (json && json.message) || fallback;
  if (typeof e === 'string') return e;
  return e.message || fallback;
}

function isTournamentSeatPending(player) {
  if (!player) return false;
  return Boolean(player.pending_verification === true || player.verified === false);
}

function extractGlobalTimeBankBonus(settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const raw = s.global_time_bank_grants ?? s.shot_clock?.global_time_bank_grants;
  if (raw == null) return 0;
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  if (Array.isArray(raw)) {
    return raw.reduce((sum, item) => {
      if (typeof item === 'number') return sum + (Number.isFinite(item) ? Math.max(0, Math.round(item)) : 0);
      const amt = Number(item?.amount ?? item?.chips ?? item?.count ?? 1);
      return sum + (Number.isFinite(amt) ? Math.max(0, Math.round(amt)) : 0);
    }, 0);
  }
  if (typeof raw === 'object') {
    if (Array.isArray(raw.grants)) {
      return extractGlobalTimeBankBonus({ global_time_bank_grants: raw.grants });
    }
    const total = Number(raw.total ?? raw.amount ?? raw.chips ?? raw.count ?? 0);
    return Number.isFinite(total) ? Math.max(0, Math.round(total)) : 0;
  }
  return 0;
}

function normalizeDealerWave5Penalties(raw) {
  if (Array.isArray(raw)) return raw.filter((item) => item && typeof item === 'object');
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.active_penalties)) return raw.active_penalties.filter((item) => item && typeof item === 'object');
    if (Array.isArray(raw.penalties)) return raw.penalties.filter((item) => item && typeof item === 'object');
    return Object.values(raw).filter((item) => item && typeof item === 'object');
  }
  return [];
}

function isDealerPenaltyActiveRecord(pen) {
  if (!pen || typeof pen !== 'object') return false;
  if (pen.active === false || pen.is_active === false) return false;
  const st = String(pen.status || '').trim().toLowerCase();
  if (['cleared', 'expired', 'resolved', 'completed', 'cancelled', 'canceled'].includes(st)) return false;
  return true;
}

function matchDealerPenaltyToSeat(seatNum, player, penalties, tableNum) {
  const targetSeat = Number(seatNum);
  const playerIds = [player?.player_id, player?.entry_id, player?.id]
    .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
    .map((v) => String(v).trim());
  const playerName = String(player?.player_name || player?.name || '').trim().toLowerCase();

  for (const pen of penalties) {
    if (!isDealerPenaltyActiveRecord(pen)) continue;
    const penTable = Number(pen.table_number);
    if (Number.isInteger(penTable) && penTable > 0 && Number.isInteger(tableNum) && tableNum > 0 && penTable !== tableNum) {
      continue;
    }
    const penSeat = Number(pen.seat_number);
    if (Number.isInteger(penSeat) && penSeat > 0 && Number.isInteger(targetSeat) && targetSeat > 0 && penSeat === targetSeat) {
      return pen;
    }
    const penIds = [pen.player_id, pen.entry_id]
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .map((v) => String(v).trim());
    if (penIds.length > 0 && playerIds.some((idVal) => penIds.includes(idVal))) {
      return pen;
    }
    const penName = String(pen.player_name || pen.name || '').trim().toLowerCase();
    if (penName && playerName && penName === playerName) {
      return pen;
    }
  }
  return null;
}

function resolveDealerTagTeamRoster(wave5Telemetry, settings, tableNum) {
  const tNum = Number(tableNum) || 0;
  const teamKey = `table-${tNum || 1}`;
  const sources = [
    wave5Telemetry?.tag_team_rosters,
    settings?.wave5_tag_team?.rosters,
    settings?.wave5_tag_team,
    settings?.tag_team?.rosters,
    settings?.tag_team,
    settings?.wave5?.tag_team,
  ];
  for (const src of sources) {
    if (!src) continue;
    if (Array.isArray(src)) {
      const match = src.find(
        (r) => r && typeof r === 'object' && (
          String(r.team_id || '') === teamKey
          || (tNum > 0 && Number(r.table_number) === tNum)
        )
      ) || src.find((r) => r && typeof r === 'object' && Array.isArray(r.members) && r.members.length >= 2);
      if (match) return match;
    } else if (typeof src === 'object') {
      if (src[teamKey] && typeof src[teamKey] === 'object') return src[teamKey];
      if (tNum > 0 && src[String(tNum)] && typeof src[String(tNum)] === 'object') return src[String(tNum)];
      if (Array.isArray(src.teams)) {
        const match = src.teams.find(
          (r) => r && typeof r === 'object' && (
            String(r.team_id || '') === teamKey
            || (tNum > 0 && Number(r.table_number) === tNum)
          )
        ) || src.teams[0];
        if (match) return match;
      }
      if (Array.isArray(src.members) || src.active_member_id || Array.isArray(src.swap_history)) {
        return src;
      }
    }
  }
  return null;
}

async function readCompactDealerBagPhotoProof(file, tableNum) {
  const cleanName = String(file?.name || 'bag.jpg').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 36);
  const sizeBytes = Number(file?.size) || 0;
  const modMs = Number(file?.lastModified) || 0;
  const fallbackFingerprint = async () => {
    try {
      if (typeof file?.arrayBuffer === 'function' && typeof crypto !== 'undefined' && crypto.subtle?.digest) {
        const buf = await file.arrayBuffer();
        const hashBuf = await crypto.subtle.digest('SHA-256', buf);
        const hex = Array.from(new Uint8Array(hashBuf)).slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
        return `BAGPROOF-T${tableNum || '0'}-${hex}-${sizeBytes}B-${cleanName}`;
      }
    } catch { /* fall through to metadata fingerprint */ }
    return `BAGPROOF-T${tableNum || '0'}-${sizeBytes}B-${modMs}-${cleanName}`;
  };

  if (typeof FileReader === 'undefined') {
    return fallbackFingerprint();
  }

  const rawDataUrl = await new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    } catch {
      resolve('');
    }
  });

  if (rawDataUrl && rawDataUrl.startsWith('data:image/') && typeof document !== 'undefined' && typeof Image !== 'undefined') {
    const thumb = await new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            const maxDim = 320;
            const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round((img.width || maxDim) * scale));
            canvas.height = Math.max(1, Math.round((img.height || maxDim) * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx) { resolve(''); return; }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const compact = canvas.toDataURL('image/jpeg', 0.65);
            resolve(compact && compact.length <= 48000 ? compact : '');
          } catch {
            resolve('');
          }
        };
        img.onerror = () => resolve('');
        img.src = rawDataUrl;
      } catch {
        resolve('');
      }
    });
    if (thumb) return thumb;
  }

  if (rawDataUrl && rawDataUrl.length <= 48000) {
    return rawDataUrl;
  }
  return fallbackFingerprint();
}

export default function DealerTablet() {

  useEffect(() => { busEmit.sessionStart('commander-dealer-tableNumber'); }, []);
  const router = useRouter();
  const { tableNumber } = router.query;
  const queryVenue = router.query.venue || router.query.venue_id || '';
  const isPreview = router.query.preview === '1';
  const { clubName, logoUrl: venueReceiptLogo } = useClubBranding();
  const [table, setTable] = useState(null);
  const [venueType, setVenueType] = useState('texas');
  const [seatedPlayers, setSeatedPlayers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [handCount, setHandCount] = useState(0);
  const [requestBoard, setRequestBoard] = useState(null);
  const requestScope = JSON.stringify([queryVenue, tableNumber, isPreview]);
  const dealerRequests = requestBoard?.scope === requestScope ? requestBoard.calls : [];
  const floorRequested = dealerRequests.some(call => call.reason === 'floor_assistance');
  const requestLocks = useRef(new Set());
  const syncSequence = useRef(0);
  const [quickCallBusy, setQuickCallBusy] = useState('');
  const [sendingFloorScope, setSendingFloorScope] = useState(null);
  const requestIconState = (reason) => {
    if (reason === 'floor_assistance' ? sendingFloorScope === requestScope : quickCallBusy === reason) return 'busy';
    const status = dealerRequests.find(call => call.reason === reason)?.status;
    return OPEN_REQUESTS[status] ? status : 'idle';
  };
  const [highHandModal, setHighHandModal] = useState(false);
  const [hhPlayerName, setHhPlayerName] = useState('');
  const [hhDescription, setHhDescription] = useState('');
  const [hhSubmitting, setHhSubmitting] = useState(false);
  const [cashActionBusy, setCashActionBusy] = useState('');
  const [cashMoveSeatFor, setCashMoveSeatFor] = useState(null);
  const [breakTimer, setBreakTimer] = useState(null);
  const [breakSeconds, setBreakSeconds] = useState(0);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [targetSeat, setTargetSeat] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [scannedMember, setScannedMember] = useState(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [nfcSupported, setNfcSupported] = useState(false);
  const [nfcListening, setNfcListening] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const animFrameRef = useRef(null);
  const detectorRef = useRef(null);
  const stopNfcRef = useRef(null);
  const playerPress = useTabletPlayerPress(JSON.stringify([queryVenue, tableNumber]));
  const playerHandoffHandled = useRef(null);
  const [tournamentDetails, setTournamentDetails] = useState(null);
  const [addTimePlayer, setAddTimePlayer] = useState(null);
  const [addTimeMinutes, setAddTimeMinutes] = useState('60');
  const [addingTime, setAddingTime] = useState(false);
  const [removingPlayer, setRemovingPlayer] = useState(false);
  const [tournamentMode, setTournamentMode] = useState(null); // null = cash, or { tournament_id, ... }
  const [bustingOut, setBustingOut] = useState(null); // player being busted
  const [confirmRemoveAll, setConfirmRemoveAll] = useState(false);
  const [removingAll, setRemovingAll] = useState(false);
  const [tournamentActionPlayer, setTournamentActionPlayer] = useState(null); // player tapped in tournament mode
  const [chipEntryPlayer, setChipEntryPlayer] = useState(null); // chip entry modal
  const [chipEntryValue, setChipEntryValue] = useState('');
  const [savingChips, setSavingChips] = useState(false);
  const chipWriteBusy = useRef(false);
  // ── Tournament Director surface (the tablet IS the TD console for this table) ──
  const [levelRemaining, setLevelRemaining] = useState(null); // ticks locally, resyncs each fetch
  const clockAnchorRef = useRef({ remaining: null, at: 0, running: false });
  const [tdBusy, setTdBusy] = useState(''); // '' | 'rebuy' | 'addon' | 'move' | 'promote' | 'restore'
  const [movePlayerFor, setMovePlayerFor] = useState(null); // player being moved to another table/seat
  const [emptySeatAction, setEmptySeatAction] = useState(null); // seat number tapped while empty
  const [seatMovePicker, setSeatMovePicker] = useState(null); // seat number to move someone INTO
  const [tdNotice, setTdNotice] = useState(null); // { title, lines: [] }
  const [lastBusted, setLastBusted] = useState(null); // { entry_id, player_name, seat_number }
  const [restoreConfirm, setRestoreConfirm] = useState(null); // 409 PAYOUT_RECORDED confirm-then-force
  const [currentDealer, setCurrentDealer] = useState(null); // { name, started_at, rotation_id }
  const [dealerPushMenu, setDealerPushMenu] = useState(false);
  const [screenLocked, setScreenLocked] = useState(false);
  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [dealerPinPurpose, setDealerPinPurpose] = useState('unlock'); // 'unlock' | 'pair' | 'audit' | 'staff_action'
  const [dealerPinActionLabel, setDealerPinActionLabel] = useState('');
  const [unlockPin, setUnlockPin] = useState('');
  const [unlockPinError, setUnlockPinError] = useState('');
  const [unlockPinBusy, setUnlockPinBusy] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(true);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
    const syncFs = () => {
      const active = Boolean(
        document.fullscreenElement
        || document.webkitFullscreenElement
        || window.navigator?.standalone === true
        || window.matchMedia?.('(display-mode: standalone)')?.matches
        || window.matchMedia?.('(display-mode: fullscreen)')?.matches
      );
      setIsFullscreen(active);
    };
    syncFs();
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
    };
  }, []);
  const [auditDrawerOpen, setAuditDrawerOpen] = useState(false);
  const [auditStaffSession, setAuditStaffSession] = useState(null);
  const [dealerHandoffBanner, setDealerHandoffBanner] = useState(null);
  const floorRequestTimerRef = useRef(null);
  const mountedRef = useRef(true);
  const cameraGenRef = useRef(0);
  const scannerOpenRef = useRef(false);
  scannerOpenRef.current = scannerOpen;
  const [dealerScanMode, setDealerScanMode] = useState(false); // true when scanning for dealer (not player)
  const [tournamentPlayerScanMode, setTournamentPlayerScanMode] = useState(false);
  const [verifyingEntryId, setVerifyingEntryId] = useState('');
  const verifyingEntriesRef = useRef(new Set());
  const breakDealerIdRef = useRef(null);
  const dealerLongPressRef = useRef(null);
  const [seatTimers, setSeatTimers] = useState({});
  const [timerNowMs, setTimerNowMs] = useState(null);
  const [houseRules, setHouseRules] = useState({});
  const [houseRuleSaving, setHouseRuleSaving] = useState('');
  const [pickupCallSeat, setPickupCallSeat] = useState(null);
  const [h4hState, setH4hState] = useState(null);
  const [h4hBusy, setH4hBusy] = useState(false);
  const [tabletPingAt, setTabletPingAt] = useState(null);
  const [activeDirectives, setActiveDirectives] = useState([]);
  const [ackedDirectiveIds, setAckedDirectiveIds] = useState({});
  const [ackingDirectiveId, setAckingDirectiveId] = useState(null);

  // Wave 4: Batch Verify Roster, Break Chip Count, Move Orders, Seat Holds, Runner Tickets, Bounty Picker, Sync & Kiosk
  const [batchVerifyOpen, setBatchVerifyOpen] = useState(false);
  const [chipCountModalOpen, setChipCountModalOpen] = useState(false);
  const [outgoingMoveOrders, setOutgoingMoveOrders] = useState([]);
  const [feederStatus, setFeederStatus] = useState(null);
  const [dismissedMoveIds, setDismissedMoveIds] = useState({});
  const [printingMoveId, setPrintingMoveId] = useState('');
  const [incomingHolds, setIncomingHolds] = useState([]);
  const [holdActionBusyKey, setHoldActionBusyKey] = useState('');
  const [runnerRequests, setRunnerRequests] = useState([]);
  const [runnerBusyKey, setRunnerBusyKey] = useState('');
  const [bountyPickerActive, setBountyPickerActive] = useState(false);
  const [highHandTicker, setHighHandTicker] = useState(null);
  const [tabletOps, setTabletOps] = useState(null);
  const [tabletToolSwitches, setTabletToolSwitches] = useState({});
  const [nextTournament, setNextTournament] = useState(null);
  const [syncStatus, setSyncStatus] = useState('polling');
  const syncStatusRef = useRef('polling');
  syncStatusRef.current = syncStatus;
  const telemetryRef = useRef(null);
  const [lastSyncedAtMs, setLastSyncedAtMs] = useState(0);
  const [queuedActionsCount, setQueuedActionsCount] = useState(0);
  const [pendingSyncEntryIds, setPendingSyncEntryIds] = useState(() => new Set());
  const [tabletLang, setTabletLang] = useState('en');
  const langInitRef = useRef(false);
  const [powerModeCommand, setPowerModeCommand] = useState(null);
  const dealerClock = useTabletCountdown(JSON.stringify([queryVenue, tableNumber, tournamentMode?.tournament_id]));
  const dealerShotClockSec = dealerClock.remaining;
  useTabletClockFeedback(dealerShotClockSec, dealerClock.phase === 'running' || dealerClock.phase === 'expired', dealerClock.cycle);
  const [dealerShotClockCollapsed, setDealerShotClockCollapsed] = useState(false);
  const [dealerSeatTimeBanks, setDealerSeatTimeBanks] = useState({});
  const [dealerActiveTimeBankSeat, setDealerActiveTimeBankSeat] = useState(null);
  const prevGlobalGrantRef = useRef({ tid: null, bonus: 0 });
  const prevFleetShotClockRef = useRef({ tid: null, active: false });
  const [breakReadiness, setBreakReadiness] = useState({
    dealer_seated: false,
    color_up_verified: false,
    bags_unbagged: false,
  });
  const [breakReadinessBusy, setBreakReadinessBusy] = useState(false);
  const [colorUpRaceOffOpen, setColorUpRaceOffOpen] = useState(false);
  const [raceOffFromDenom, setRaceOffFromDenom] = useState(25);
  const [raceOffToDenom, setRaceOffToDenom] = useState(100);
  const [raceOffInputs, setRaceOffInputs] = useState({});
  const [momentDrawerOpen, setMomentDrawerOpen] = useState(false);
  const [momentSeatNum, setMomentSeatNum] = useState('');
  const [taggingMomentKey, setTaggingMomentKey] = useState('');
  const [bagPhotoProofOpen, setBagPhotoProofOpen] = useState(false);
  const [bagProofEntryId, setBagProofEntryId] = useState('');
  const [bagProofSeal, setBagProofSeal] = useState('');
  const [bagProofChips, setBagProofChips] = useState('');
  const [bagProofPhotoRef, setBagProofPhotoRef] = useState('');
  const [bagProofDealerBadge, setBagProofDealerBadge] = useState('');
  const [bagProofPlayerPin, setBagProofPlayerPin] = useState('');
  const [bagProofSubmitting, setBagProofSubmitting] = useState(false);

  // Wave 5/6 Table Action Bar state
  const [wave5DrawerOpen, setWave5DrawerOpen] = useState(false);
  const [chipRaceWizardOpen, setChipRaceWizardOpen] = useState(false);
  const [wave5ActionBusy, setWave5ActionBusy] = useState('');
  const [wave5MixedHandNum, setWave5MixedHandNum] = useState(1);
  const [wave5TagTeamIdx, setWave5TagTeamIdx] = useState(0);
  const [wave5TagTeamSwaps, setWave5TagTeamSwaps] = useState([]);

  // Staff session token for write operations (x-staff-session header)
  // Preserve ONLY non-PII venue_id across revocation wipes so on-device PIN recovery works without ?venue=.
  const [venueId] = useState(() => getVenueId());
  const lastKnownVenueIdRef = useRef('');
  const rawEffectiveVenueId = table?.venue_id || queryVenue || venueId || '';
  if (rawEffectiveVenueId) lastKnownVenueIdRef.current = String(rawEffectiveVenueId);
  const effectiveVenueId = rawEffectiveVenueId || lastKnownVenueIdRef.current || '';
  const effectiveVenueIdRef = useRef(effectiveVenueId);
  effectiveVenueIdRef.current = effectiveVenueId;

  // Synchronized 30m / 15m / 5m Free Roll Cutoff & Check-In Countdown Alert
  const [dealerFreerolls, setDealerFreerolls] = useState([]);
  useEffect(() => {
    if (!effectiveVenueId) {
      setDealerFreerolls([]);
      return undefined;
    }
    let alive = true;
    const controller = new AbortController();
    const loadDealerFreerolls = async () => {
      try {
        const res = await commanderFetch(
          `/api/commander/freerolls/public?venue_id=${encodeURIComponent(String(effectiveVenueId))}`,
          { signal: controller.signal }
        );
        if (!alive || !res?.ok) return;
        const json = await res.json().catch(() => null);
        if (!alive || !json || json.success === false) return;
        const d = apiData(json);
        const list = asArray(d.freerolls).length > 0
          ? asArray(d.freerolls)
          : (d.freeroll && typeof d.freeroll === 'object' ? [d.freeroll] : asArray(json.data));
        setDealerFreerolls(list.filter((item) => item && typeof item === 'object'));
      } catch {
        // Fail-silent by contract
      }
    };
    loadDealerFreerolls();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadDealerFreerolls();
    }, 60000);
    return () => {
      alive = false;
      controller.abort();
      clearInterval(timer);
    };
  }, [effectiveVenueId]);

  const dealerFreerollCutoffAlert = useMemo(() => {
    if (!Array.isArray(dealerFreerolls) || dealerFreerolls.length === 0) return null;
    if (!Number.isFinite(timerNowMs) || timerNowMs <= 0) return null;
    const nowMsVal = timerNowMs;
    let best = null;
    for (const fr of dealerFreerolls) {
      const alert = computeCutoffCountdownAlert({ freeroll: fr, nowMs: nowMsVal, lang: tabletLang });
      if (!alert) continue;
      if (!best || alert.minutesRemaining < best.minutesRemaining) {
        best = alert;
      }
    }
    return best;
  }, [dealerFreerolls, timerNowMs, tabletLang]);

  // Wave 3: Tablet battery & camera permission telemetry, ping alert, revocation guard, wake lock & offline sync strip
  const { batteryPct, isCharging, cameraPermission = 'unknown' } = useTabletBatteryTelemetry();
  const batteryRef = useRef({ batteryPct: null, isCharging: null, cameraPermission: 'unknown' });
  batteryRef.current = { batteryPct, isCharging, cameraPermission };

  const {
    revokedState,
    inspectResponse: inspectRevocation,
    clearRevokedState,
  } = useTabletRevocationGuard({ tableNumber, venueId: effectiveVenueId });
  const inspectRevocationRef = useRef(inspectRevocation);
  inspectRevocationRef.current = inspectRevocation;
  const revokedStateRef = useRef(revokedState);
  revokedStateRef.current = revokedState;
  const revokedSyncRef = useRef(false);
  const resetRevokedState = useCallback(() => {
    revokedSyncRef.current = false;
    clearRevokedState();
  }, [clearRevokedState]);

  const wipeLocalDealerStateRef = useRef(null);

  const createDealerFetch = useCallback((vidOverride) => {
    const vid = vidOverride || table?.venue_id || queryVenue || venueId || lastKnownVenueIdRef.current || '';
    const hasCred = !isPreview && Boolean(getDeviceCredential(vid, tableNumber));
    if (!hasCred) return commanderFetch;
    const hasStaff = Boolean(getStaffSession());
    return createGuardedTabletFetch({
      venueId: vid,
      tableNumber,
      onRevoked: (status, json, sentToken) => {
        const handled = Boolean(inspectRevocationRef.current(status, json, sentToken));
        if (handled) {
          revokedSyncRef.current = true;
          wipeLocalDealerStateRef.current?.();
        }
      },
      fetchImpl: hasStaff ? commanderFetch : (u, init) => fetch(u, init),
    });
  }, [table?.venue_id, queryVenue, venueId, isPreview, tableNumber]);

  // Realtime, polling and the dealer's own actions all refetch, and two
  // fetches can be in flight at once. Only the newest may write the seats, or
  // an older response landing last puts back the pre-seat count (QA A19).
  const fetchSeqRef = useRef(0);
  // Floor and tablet-data can both return complete tournament rosters. Order
  // their snapshots by request start, even when hand-for-hand delays the floor.
  const rosterRevision = useRef(0);
  const credentialEpoch = useRef(0);
  const appliedRosterRevision = useRef(0);
  const rosterTournament = useRef(null);
  const fetchTable = useCallback(async (signal) => {
    if (!router.isReady || !tableNumber) return;
    const initialVid = queryVenue || venueId || lastKnownVenueIdRef.current || '';
    if (!isPreview && (revokedSyncRef.current || revokedStateRef.current?.revoked) && !getDeviceCredential(initialVid, tableNumber) && !getStaffSession()) {
      setLoading(false);
      return;
    }
    const seq = ++fetchSeqRef.current;
    const isStale = () => seq !== fetchSeqRef.current || signal?.aborted;
    try {
      const fetchOpts = signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {};
      const dFetch = createDealerFetch(initialVid);
      // Fetch table by number (works on PIN-only terminals via guardStaff AND paired tablets via x-device-credential)
      const tableRes = await dFetch(`/api/commander/tables/by-number?tableNumber=${tableNumber}${initialVid ? `&venue_id=${encodeURIComponent(initialVid)}` : ''}`, fetchOpts);
      const tableJson = await readJson(tableRes);
      if (isStale()) return;
      if (!tableRes.ok || !tableJson?.success) {
        setLoadError(apiError(tableRes, tableJson, 'Dealer Table'));
        setLoading(false);
        return;
      }
      const tbl = apiData(tableJson);
      if (isStale()) return;
      if (Number(tbl.table_number) !== Number(tableNumber) || (initialVid && String(tbl.venue_id) !== String(initialVid))) {
        setLoadError('Could Not Load Dealer Table');
        return;
      }
      const nextTournament = tbl.tournament_id || null;
      if (rosterTournament.current !== nextTournament) {
        // Discard the previous game's seats before requesting the new roster.
        rosterTournament.current = nextTournament;
        appliedRosterRevision.current = ++rosterRevision.current;
        setSeatedPlayers([]);
        setTournamentMode(null);
        setH4hState(null);
      }
      setTable(tbl);
      if (tbl.venue_type) setVenueType(tbl.venue_type);
      setHandCount(tbl.hands_dealt || 0);

      const resolvedVenueId = tbl.venue_id || queryVenue || getVenueId() || '';
      const scopedFetch = createDealerFetch(resolvedVenueId);

      // Fetch current dealer scoped strictly to venue_id
      if (resolvedVenueId) {
        try {
          const dealerRes = await scopedFetch(
            `/api/commander/dealer/current?table=${tableNumber}&venue_id=${encodeURIComponent(resolvedVenueId)}`
          );
          if (!dealerRes.ok) throw new Error(`Dealer Fetch Failed (${dealerRes.status})`);
          const dealerJson = await dealerRes.json();
          if (isStale()) return;
          const dPayload = apiData(dealerJson);
          if (dealerJson.success && dPayload.dealer) {
            setCurrentDealer(dPayload.dealer);
          } else {
            setCurrentDealer(null);
          }
        } catch {
          if (!isStale()) setCurrentDealer(null);
        }
      }

      if (isStale()) return;

      // Route based on table mode set by floor manager in Table Assignments
      if (tbl.tournament_id) {
        try {
          const revision = ++rosterRevision.current;
          const tRes = await scopedFetch(
            `/api/commander/tournaments/${tbl.tournament_id}/floor-view?include=tournament,clock,stats,alerts,tables,alternates`
          );
          if (!tRes.ok) throw new Error(`Tournament Fetch Failed (${tRes.status})`);
          const tJson = await tRes.json();
          if (isStale()) return;
          if (tJson?.success && Array.isArray(apiData(tJson).tables)) {
            const tData = apiData(tJson);
            setLoadError(null);
            setTournamentMode({
              tournament_id: tbl.tournament_id,
              name: tData?.tournament?.name || tbl.tournament?.name || 'Tournament',
              status: tData?.tournament?.status || tbl.tournament?.status || null,
              tournament_type: tData?.tournament?.tournament_type || tbl.tournament?.tournament_type || null,
              settings: tData?.tournament?.settings || tbl.tournament?.settings || {},
              currency: tData?.tournament?.settings?.currency || 'USD',
              bounty_amount: Number(tData?.tournament?.bounty_amount || 0),
              allows_rebuys: tData?.tournament?.allows_rebuys !== false,
              allows_addon: tData?.tournament?.allows_addon !== false,
              rebuy_amount: Number(tData?.tournament?.rebuy_amount || 0),
              addon_amount: Number(tData?.tournament?.addon_amount || 0),
              players_remaining: tData?.stats?.players_remaining || 0,
              total_entries: tData?.stats?.total_entries || 0,
              average_stack: tData?.stats?.average_stack || 0,
              total_chips_in_play: Number(tData?.stats?.total_chips_in_play || tData?.stats?.total_chips || 0),
              on_break: tData?.alerts?.on_break === true,
              hand_for_hand: tData?.alerts?.hand_for_hand === true,
              clock: tData?.clock || null,
              wave5_telemetry: tData?.wave5_telemetry || tData?.tournament?.wave5_telemetry || tData?.clock?.wave5_telemetry || null,
              tables: asArray(tData?.tables),
              alternates: asArray(tData?.alternates),
              breaking_order: asArray(tData?.breaking_order || tData?.alerts?.breaking_order || tData?.clock?.breaking_order),
              next_to_break_table: tData?.next_to_break_table ?? tData?.alerts?.next_to_break_table ?? tData?.clock?.next_to_break_table ?? null,
            });
            try {
              const h4hRes = await scopedFetch(`/api/commander/tournaments/${tbl.tournament_id}/hand-for-hand`, fetchOpts);
              if (h4hRes.ok) {
                const h4hJson = await readJson(h4hRes);
                if (h4hJson?.success && !isStale()) setH4hState(apiData(h4hJson));
              }
            } catch { /* non-fatal H4H sync */ }
            if (isStale()) return;
            const remainingSeconds = tData?.clock?.clock_state?.remaining_seconds;
            clockAnchorRef.current = {
              remaining: typeof remainingSeconds === 'number' ? remainingSeconds : null,
              at: Date.now(),
              running: tData?.clock?.clock_state?.status === 'running'
            };
            setLevelRemaining(typeof remainingSeconds === 'number' ? remainingSeconds : null);
            const thisTable = asArray(tData?.tables).find(t => String(t.table_number) === String(tableNumber));
            if (revision < appliedRosterRevision.current) return;
            appliedRosterRevision.current = revision;
            if (thisTable && !isStale()) {
              setSeatedPlayers(asArray(thisTable.players).map(p => ({
                ...p,
                entry_id: p.entry_id || p.id,
                tournament_id: p.tournament_id || tbl.tournament_id,
                session_id: p.entry_id || p.id,
                player_name: p.player_name,
                seat_number: p.seat_number,
                current_chips: p.current_chips,
                status: p.status || p.tournament_status || 'active',
                tournament_status: p.tournament_status || p.status || 'active',
                verified: p.verified,
                verified_at: p.verified_at || null,
                verified_by: p.verified_by || null,
                pending_verification: isTournamentSeatPending(p),
                incoming_move: Boolean(p.incoming_move),
                incoming_move_from: p.incoming_move_from || null,
                absent_marked: Boolean(p.absent_marked),
                bounties_collected: Number(p.bounties_collected || 0),
                bounty_value: Number(p.bounty_value || 0),
                bounty_winnings: Number(p.bounty_winnings || 0),
                is_tournament_player: true,
                time_remaining: null
              })));
            } else if (!isStale()) {
              setSeatedPlayers([]);
            }
          } else throw new Error('Tournament Roster Unavailable');
        } catch (e) {
          if (!isStale()) {
            console.warn('Tournament fetch error:', e);
            setLoadError('Could Not Load Dealer Table');
          }
        }
      } else {
        // CASH MODE or INACTIVE - ALWAYS pass &venue_id= to /api/commander/dealer/sessions
        if (!isStale()) {
          setTournamentMode(null);
          setH4hState(null);
          clockAnchorRef.current = { remaining: null, at: 0, running: false };
          setLevelRemaining(null);
        }
        if (tbl.mode === 'tournament' || tbl.table_purpose === 'tournament') {
          setSeatedPlayers([]);
          setLoadError(null);
          return;
        }
        if (resolvedVenueId) {
          try {
            const sessionsRes = await scopedFetch(
              `/api/commander/dealer/sessions?table=${tableNumber}&venue_id=${encodeURIComponent(resolvedVenueId)}`
            );
            if (!sessionsRes.ok) throw new Error(`Sessions Fetch Failed (${sessionsRes.status})`);
            const sessionsJson = await sessionsRes.json();
            if (!Array.isArray(sessionsJson?.data) || !sessionsJson.success) throw new Error('Cash Roster Unavailable');
            if (sessionsJson.success && !isStale()) {
              setLoadError(null);
              setSeatedPlayers(asArray(sessionsJson.data));
            }
          } catch (e) {
            if (!isStale()) {
              console.warn('Sessions fetch error:', e);
              setLoadError('Could Not Load Dealer Table');
            }
          }
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError' && !isStale()) {
        console.warn(err);
        setLoadError('Could Not Load Dealer Table');
      }
    } finally {
      if (!isStale()) setLoading(false);
    }
  }, [router.isReady, tableNumber, queryVenue, venueId, createDealerFetch]);

  useEffect(() => {
    if (!router.isReady || !tableNumber) return;
    const controller = new AbortController();
    fetchTable(controller.signal);
    return () => { controller.abort(); };
  }, [router.isReady, tableNumber, fetchTable]);

  const { pingActive, dismissPing } = useTabletPingAlert(isPreview ? null : tabletPingAt);
  const { isActive: wakeLockActive } = useScreenWakeLock(!isPreview);

  // Shared zero-PII local wipe when this dealer tablet is revoked remotely or via 401/403.
  // Retains ONLY non-PII lastKnownVenueIdRef so on-device Staff PIN recovery works without ?venue=.
  const wipeLocalDealerState = useCallback(({
    reason = '',
    reassignedToTable = null,
    triggerRevokedGuard = false,
  } = {}) => {
    revokedSyncRef.current = true;
    // A response authenticated before unpairing must not restore wiped data.
    fetchSeqRef.current++;
    credentialEpoch.current++;
    syncSequence.current++;
    rosterTournament.current = null;
    setLoading(false);
    setLastSyncedAtMs(0);
    setHighHandTicker(null);
    setH4hState(null);
    const activeVid = effectiveVenueIdRef.current || queryVenue || venueId || lastKnownVenueIdRef.current || '';
    clearDeviceCredential(activeVid, tableNumber);
    if (activeVid && tableNumber) clearTabletOfflineQueue(activeVid, tableNumber);
    clearTabletOfflineQueue();
    import('../../../src/lib/commander/offlineQueue')
      .then((m) => m.clearOfflineQueue?.())
      .catch(() => {});
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem('commander_staff');
        window.localStorage.removeItem('commander_staff_override');
        window.localStorage.removeItem('commander_device_token');
        window.sessionStorage.removeItem('commander_kiosk_pin_handoff');
        window.sessionStorage.removeItem('commander_staff_override');
        const keysToRemove = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const k = window.localStorage.key(i);
          if (k && (
            k.startsWith('commander_device_credential')
            || k.startsWith('commander_seat_timers_')
            || k.startsWith('commander_pending_actions_v1')
          )) {
            keysToRemove.push(k);
          }
        }
        for (const k of keysToRemove) {
          window.localStorage.removeItem(k);
        }
      } catch { /* ignore unavailable storage */ }
    }
    setTable(null);
    setSeatedPlayers([]);
    setDisplayPlayers([]);
    setCurrentDealer(null);
    setTournamentMode(null);
    setSeatTimers({});
    setActiveDirectives([]);
    setOutgoingMoveOrders([]);
    setIncomingHolds([]);
    setRunnerRequests([]);
    setRequestBoard({ scope: '', calls: [] });
    setQueuedActionsCount(0);
    setPendingSyncEntryIds(new Set());
    setLastBusted(null);
    setScannerOpen(false);
    setTargetSeat(null);
    setScannedMember(null);
    setAddTimePlayer(null);
    setCashMoveSeatFor(null);
    setHighHandModal(false);
    setTournamentActionPlayer(null);
    setBountyPickerActive(false);
    setChipEntryPlayer(null);
    setMovePlayerFor(null);
    setEmptySeatAction(null);
    setSeatMovePicker(null);
    setTdNotice(null);
    setRestoreConfirm(null);
    setConfirmRemoveAll(false);
    setDealerPushMenu(false);
    setBatchVerifyOpen(false);
    setChipCountModalOpen(false);
    setColorUpRaceOffOpen(false);
    setMomentDrawerOpen(false);
    setBagPhotoProofOpen(false);
    setAuditDrawerOpen(false);
    setAuditStaffSession(null);
    setDealerHandoffBanner(null);
    setPinModalOpen(false);
    setScreenLocked(false);
    setUnlockPin('');
    if (triggerRevokedGuard) {
      revokedSyncRef.current = true;
      inspectRevocationRef.current(401, {
        revoked: true,
        code: 'device_revoked',
        message: reason || 'Tablet Unpaired - Scan Or Enter Manager PIN',
        reassigned_to_table: reassignedToTable ?? null,
      });
    }
  }, [queryVenue, venueId, tableNumber]);
  wipeLocalDealerStateRef.current = wipeLocalDealerState;

  const fetchTabletSync = useCallback(async (signal) => {
    if (!router.isReady || !tableNumber) return;
    const vid = table?.venue_id || queryVenue || venueId || lastKnownVenueIdRef.current || '';
    const hasDeviceCred = !isPreview && Boolean(getDeviceCredential(vid, tableNumber));
    if (!isPreview && (revokedSyncRef.current || revokedStateRef.current?.revoked) && !hasDeviceCred && !getStaffSession()) {
      return;
    }
    try {
      const sequence = ++syncSequence.current;
      const revision = ++rosterRevision.current;
      const baseUrl = `/api/commander/dealer/tablet-data?table=${encodeURIComponent(tableNumber)}${vid ? `&venue_id=${encodeURIComponent(vid)}` : ''}${isPreview ? '&preview=1' : ''}`;
      const fetchOpts = signal && typeof signal === 'object' && 'aborted' in signal ? { signal } : {};
      const liveTelemetry = !isPreview && telemetryRef.current
        ? {
          ...telemetryRef.current,
          battery_pct: batteryRef.current.batteryPct ?? telemetryRef.current.battery_pct,
          battery_charging: batteryRef.current.isCharging ?? telemetryRef.current.battery_charging,
          camera_permission: batteryRef.current.cameraPermission !== 'unknown'
            ? batteryRef.current.cameraPermission
            : telemetryRef.current.camera_permission,
        }
        : null;
      const syncUrl = isPreview
        ? baseUrl
        : liveTelemetry
          ? appendTelemetryQueryParams(baseUrl, liveTelemetry)
          : appendBatteryQueryParams(baseUrl, batteryRef.current);
      const telemetryHeaders = isPreview
        ? {}
        : {
          ...buildBatteryHeaders(batteryRef.current),
          ...(liveTelemetry ? buildTelemetryHeaders(liveTelemetry) : {}),
        };

      let res;
      if (hasDeviceCred) {
        const guardedFetch = createGuardedTabletFetch({
          venueId: vid,
          tableNumber,
          onRevoked: (status, json, sentToken) => {
            const handled = Boolean(inspectRevocationRef.current(status, json, sentToken));
            if (handled) {
              revokedSyncRef.current = true;
              wipeLocalDealerStateRef.current?.();
            }
          },
        });
        res = await guardedFetch(syncUrl, { ...fetchOpts, headers: telemetryHeaders });
      } else {
        res = await commanderFetch(syncUrl, { ...fetchOpts, headers: telemetryHeaders });
      }

      const json = await readJson(res);
      if (sequence !== syncSequence.current || fetchOpts.signal?.aborted) return;
      if (!res.ok || !json?.success) {
        if (!isPreview && !hasDeviceCred && (res.status === 401 || res.status === 403)) {
          const handled = Boolean(inspectRevocationRef.current(res.status, json, null));
          if (handled) {
            revokedSyncRef.current = true;
            wipeLocalDealerStateRef.current?.();
          }
        }
        return;
      }
      const d = apiData(json);
      if (!isPreview && (revokedSyncRef.current || revokedStateRef.current?.revoked) && d.access === 'public') {
        return;
      }
      if (d.access === 'device' || d.access === 'staff') {
        resetRevokedState();
      }
      if (d.table?.venue_id) lastKnownVenueIdRef.current = String(d.table.venue_id);
      setRequestBoard({ scope: requestScope, calls: Array.isArray(d.dealer_requests) ? d.dealer_requests : [] });
      if (d.venue_type) setVenueType(d.venue_type);
      if (d.table?.house_rules && typeof d.table.house_rules === 'object' && !Array.isArray(d.table.house_rules)) {
        setHouseRules((prev) => ({ ...prev, ...d.table.house_rules }));
      }
      // A chair is not an identity. Keep floor-only fields for the same
      // entry, but include moves, replacements, departures and empty tables.
      if ((d.access === 'device' || d.access === 'staff') &&
          d.table?.tournament_id &&
          d.table.tournament_id === rosterTournament.current &&
          Number(d.table.table_number) === Number(tableNumber) &&
          (!vid || String(d.table.venue_id) === String(vid)) &&
          revision > appliedRosterRevision.current && Array.isArray(d.players) &&
          d.players.every(p => p?.entry_id || p?.id)) {
        appliedRosterRevision.current = revision;
        setSeatedPlayers(prev => {
          const byEntry = new Map(prev.map(p => [p.entry_id, p]));
          return d.players.map(match => {
            const id = match.entry_id || match.id;
            const existing = byEntry.get(id) || {};
            const verified = match.verified !== undefined ? Boolean(match.verified) : existing.verified;
            return {
              ...existing,
              ...match,
              entry_id: id,
              session_id: id,
              tournament_id: d.table.tournament_id,
              player_name: existing.player_name || match.player_name,
              is_tournament_player: true,
              time_remaining: null,
              verified,
              verified_at: verified === false ? null : (match.verified_at ?? null),
              verified_by: verified === false ? null : (match.verified_by ?? null),
              pending_verification: isTournamentSeatPending(match),
            };
          });
        });
      }
      setOutgoingMoveOrders(asArray(d.outgoing_move_orders));
      setFeederStatus(d.feeder_status && typeof d.feeder_status === 'object' ? d.feeder_status : null);
      setIncomingHolds(asArray(d.incoming_holds));
      setRunnerRequests(asArray(d.runner_requests));
      setHighHandTicker(d.high_hand_ticker || d.high_hand || null);
      setTournamentDetails(d.tournament || null);
      setTabletOps(d.tablet_ops && typeof d.tablet_ops === 'object' ? d.tablet_ops : {});
      setTabletToolSwitches(d.tournament_tools && typeof d.tournament_tools === 'object' ? d.tournament_tools : {});
      setNextTournament(d.next_tournament || null);
      setLastSyncedAtMs(Date.now());
      setTabletPingAt(d.ping_requested_at || null);
      setActiveDirectives(asArray(d.active_directives));
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('[dealer/[tableNumber]] tablet sync warning:', err?.message || err);
      }
    }
  }, [router.isReady, tableNumber, table?.venue_id, queryVenue, venueId, isPreview, resetRevokedState, requestScope]);

  const fetchTableRef = useRef(fetchTable);
  fetchTableRef.current = fetchTable;
  const fetchTabletSyncRef = useRef(fetchTabletSync);
  fetchTabletSyncRef.current = fetchTabletSync;

  useEffect(() => {
    if (!router.isReady || !tableNumber) return undefined;
    const ctrl = new AbortController();
    fetchTabletSync(ctrl.signal);
    const poll = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchTabletSync(ctrl.signal);
    }, 15000);
    return () => {
      ctrl.abort();
      clearInterval(poll);
    };
  }, [router.isReady, tableNumber, fetchTabletSync]);

  const refreshOfflineQueueState = useCallback(() => {
    const pending = getPendingTabletActions(effectiveVenueId, tableNumber);
    setQueuedActionsCount(pending.length);
    setPendingSyncEntryIds(getPendingVerifyEntryIds(effectiveVenueId, tableNumber));
  }, [effectiveVenueId, tableNumber]);

  const flushScopedOfflineQueue = useCallback(async () => {
    if (isPreview || !tableNumber || !effectiveVenueId) return;
    const res = await flushTabletOfflineQueue(effectiveVenueId, tableNumber, createDealerFetch(effectiveVenueId));
    refreshOfflineQueueState();
    if (res.succeeded > 0) {
      fetchTable();
      fetchTabletSync();
      broadcastChange('tournaments');
      broadcastChange('tables');
    }
  }, [isPreview, tableNumber, effectiveVenueId, createDealerFetch, refreshOfflineQueueState, fetchTable, fetchTabletSync]);

  // Wait for first tablet-data payload before locking in venue default_tablet_language
  useEffect(() => {
    if (langInitRef.current || typeof window === 'undefined') return;
    try {
      const stored = window.localStorage.getItem('commander_tablet_lang');
      if (stored) {
        langInitRef.current = true;
        setTabletLang(String(stored).toLowerCase().startsWith('es') ? 'es' : 'en');
        return;
      }
      if (tabletOps === null) return;
      langInitRef.current = true;
      setTabletLang(readStoredTabletLang(tabletOps?.default_tablet_language || 'en'));
    } catch { /* ignore */ }
  }, [tabletOps]);

  useEffect(() => {
    if (!tableNumber) return undefined;
    refreshOfflineQueueState();
    if (typeof navigator !== 'undefined' && navigator.onLine && !isPreview) {
      flushScopedOfflineQueue().catch(() => {});
    }
    if (typeof window === 'undefined') return undefined;
    const onQueueChange = () => refreshOfflineQueueState();
    window.addEventListener(TABLET_QUEUE_CHANGE_EVENT, onQueueChange);
    return () => window.removeEventListener(TABLET_QUEUE_CHANGE_EVENT, onQueueChange);
  }, [tableNumber, effectiveVenueId, isPreview, refreshOfflineQueueState, flushScopedOfflineQueue]);

  const {
    dimmed: kioskDimmed,
    wake: wakeKioskDim,
    driftOffset: dimDriftOffset,
    bootVersion,
    kioskRootStyle,
  } = useTabletKioskGuard({
    tableStatus: table?.status || '',
    playerCount: seatedPlayers.length,
    preview: isPreview,
    idleDimMinutes: Number(tabletOps?.idle_tablet_dim_minutes) || 15,
    powerModeCommand,
  });

  const { isOnline, justReconnected } = useTabletOnlineStatus({
    onReconnect: () => {
      fetchTable();
      fetchTabletSync();
      if (!isPreview) {
        flushScopedOfflineQueue().catch(() => {});
        import('../../../src/lib/commander/offlineQueue')
          .then((mod) => mod.flushOfflineQueue?.())
          .catch(() => {});
      }
    },
  });

  // Collect live device telemetry safely for periodic heartbeats
  useEffect(() => {
    if (isPreview) return undefined;
    let cancelled = false;
    const refreshTelemetry = () => {
      collectTabletTelemetry({
        wakeLockActive,
        syncMode: isOnline ? syncStatusRef.current : 'offline',
        appVersion: bootVersion,
      }).then((snap) => {
        if (!cancelled && snap) telemetryRef.current = snap;
      }).catch(() => {});
    };
    refreshTelemetry();
    const id = setInterval(refreshTelemetry, 30000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [isPreview, wakeLockActive, isOnline, syncStatus, bootVersion]);

  // Ephemeral in-memory audit PIN session: clear on 15m TTL, tab hide, or unmount
  useEffect(() => {
    if (!auditStaffSession) return undefined;
    const expiryTimer = setTimeout(() => {
      setAuditStaffSession(null);
      setAuditDrawerOpen(false);
    }, 15 * 60 * 1000);
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        setAuditStaffSession(null);
        setAuditDrawerOpen(false);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      clearTimeout(expiryTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [auditStaffSession]);

  // Auto-dismiss Dealer Handoff Banner after 5 seconds
  useEffect(() => {
    if (!dealerHandoffBanner) return undefined;
    const t = setTimeout(() => setDealerHandoffBanner(null), 5000);
    return () => clearTimeout(t);
  }, [dealerHandoffBanner]);

  // Track mount status & clean up any pending timers/camera tracks on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cameraGenRef.current += 1;
      if (floorRequestTimerRef.current) {
        clearTimeout(floorRequestTimerRef.current);
        floorRequestTimerRef.current = null;
      }
      if (dealerLongPressRef.current && dealerLongPressRef.current !== 'fired') {
        clearTimeout(dealerLongPressRef.current);
        dealerLongPressRef.current = null;
      }
      if (animFrameRef.current) {
        clearTimeout(animFrameRef.current);
        animFrameRef.current = null;
      }
      if (streamRef.current) {
        try { streamRef.current.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
        streamRef.current = null;
      }
      setAuditStaffSession(null);
    };
  }, []);

  // Wave 4 Security: Redeem short-lived ?pair= code on mount and strip immediately from URL
  const pairAttemptedRef = useRef('');
  const rawPairCode = typeof router.query.pair === 'string' ? router.query.pair.trim() : '';
  useEffect(() => {
    if (!router.isReady || isPreview || !tableNumber || !rawPairCode) return;
    const attemptKey = `${tableNumber}:${rawPairCode}`;
    if (pairAttemptedRef.current === attemptKey) return;
    pairAttemptedRef.current = attemptKey;
    const epoch = credentialEpoch.current;
    const currentAttempt = () => mountedRef.current && credentialEpoch.current === epoch && pairAttemptedRef.current === attemptKey;

    if (typeof window !== 'undefined' && window.history?.replaceState) {
      try {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('pair');
        window.history.replaceState(window.history.state, '', `${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);
      } catch { /* ignore history API errors */ }
    }

    let resolvedVenueForUrl = queryVenue || '';
    (async () => {
      try {
        const res = await fetch('/api/commander/dealer/device-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'redeem_pairing_code',
            pairing_code: rawPairCode,
            table_number: Number(tableNumber),
            ...(queryVenue ? { venue_id: queryVenue } : {}),
          }),
        });
        const json = await readJson(res);
        if (!currentAttempt()) return;
        const payload = apiData(json);
        const mintedToken = String(payload?.device_token || payload?.token || payload?.credential || '').trim();
        const targetVenue = payload?.venue_id || queryVenue || effectiveVenueIdRef.current || venueId || '';
        const targetTable = payload?.table_number ?? Number(tableNumber);
        if (targetVenue && !resolvedVenueForUrl) {
          resolvedVenueForUrl = String(targetVenue);
        }
        if (res.ok && json?.success && mintedToken && targetVenue && Number(targetTable) === Number(tableNumber) && (!queryVenue || String(targetVenue) === String(queryVenue))) {
          const stored = storeDeviceCredential(targetVenue, mintedToken, payload?.expires_at || null, targetTable);
          if (stored) {
            lastKnownVenueIdRef.current = String(targetVenue);
            effectiveVenueIdRef.current = String(targetVenue);
            resetRevokedState();
            setToast({ type: 'success', text: 'Tablet Paired With This Table' });
            fetchTableRef.current?.();
            fetchTabletSyncRef.current?.();
          } else {
            setToast({ type: 'error', text: 'Pairing Code Expired Or Invalid - Regenerate Sheet' });
          }
        } else {
          setToast({
            type: 'error',
            text: apiMessage(json, 'Pairing Code Expired Or Invalid - Regenerate Sheet'),
          });
        }
      } catch {
        if (currentAttempt()) {
          setToast({ type: 'error', text: 'Pairing Code Expired Or Invalid - Regenerate Sheet' });
        }
      } finally {
        if (currentAttempt()) {
          const nextQuery = { tableNumber: String(tableNumber) };
          if (resolvedVenueForUrl) nextQuery.venue = String(resolvedVenueForUrl);
          router.replace(
            { pathname: '/commander/dealer/[tableNumber]', query: nextQuery },
            undefined,
            { shallow: true }
          ).catch(() => {});
        }
      }
    })();
  }, [router, router.isReady, isPreview, tableNumber, rawPairCode, queryVenue, venueId, resetRevokedState]);

  const acknowledgeDirective = useCallback(async (directive) => {
    if (isPreview || !directive?.id || ackingDirectiveId === directive.id) return;
    const parsedTable = parseInt(tableNumber, 10);
    if (!Number.isInteger(parsedTable) || parsedTable < 1) return;
    const dirId = directive.id;
    setAckingDirectiveId(dirId);
    setAckedDirectiveIds((prev) => ({ ...prev, [dirId]: true }));
    try {
      const vid = table?.venue_id || venueId || lastKnownVenueIdRef.current || '';
      const hasDeviceCred = Boolean(getDeviceCredential(vid, tableNumber));
      const fetcher = hasDeviceCred
        ? createGuardedTabletFetch({
          venueId: vid,
          tableNumber,
          onRevoked: (status, json, sentToken) => {
            const handled = Boolean(inspectRevocationRef.current(status, json, sentToken));
            if (handled) {
              revokedSyncRef.current = true;
              wipeLocalDealerStateRef.current?.();
            }
          },
        })
        : commanderFetch;
      const res = await fetcher('/api/commander/floor/directives', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'acknowledge',
          directive_id: dirId,
          table_number: parsedTable,
          venue_id: vid || undefined,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        if (!hasDeviceCred && (res.status === 401 || res.status === 403)) {
          const handled = Boolean(inspectRevocationRef.current(res.status, json, null));
          if (handled) {
            revokedSyncRef.current = true;
            wipeLocalDealerStateRef.current?.();
          }
        }
        setAckedDirectiveIds((prev) => {
          const next = { ...prev };
          delete next[dirId];
          return next;
        });
        setToast({ type: 'error', text: apiMessage(json, 'Could Not Acknowledge Directive') });
        return;
      }
      setActiveDirectives((prev) => prev.filter((item) => item.id !== dirId));
      setToast({ type: 'success', text: 'Floor Directive Acknowledged' });
      broadcastChange('tables');
    } catch {
      setAckedDirectiveIds((prev) => {
        const next = { ...prev };
        delete next[dirId];
        return next;
      });
      setToast({ type: 'error', text: 'Network Error - Try Again' });
    } finally {
      setAckingDirectiveId(null);
    }
  }, [isPreview, ackingDirectiveId, tableNumber, table?.venue_id, venueId]);

  const seatTimerStorageKey = tableNumber
    ? `commander_seat_timers_${effectiveVenueId || 'default'}_t${tableNumber}`
    : '';
  const houseRulesStorageKey = tableNumber
    ? `commander_table_house_rules_${effectiveVenueId || 'default'}_t${tableNumber}`
    : '';

  const reloadLocalSeatTimers = useCallback(() => {
    if (typeof window === 'undefined' || !seatTimerStorageKey) return;
    try {
      const raw = window.localStorage.getItem(seatTimerStorageKey);
      const parsed = raw ? JSON.parse(raw) : {};
      setSeatTimers(parsed && typeof parsed === 'object' ? parsed : {});
    } catch {
      setSeatTimers({});
    }
  }, [seatTimerStorageKey]);

  const reloadLocalHouseRules = useCallback(() => {
    if (typeof window === 'undefined' || !houseRulesStorageKey) return;
    try {
      const raw = window.localStorage.getItem(houseRulesStorageKey);
      const parsed = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === 'object') {
        setHouseRules((prev) => ({ ...prev, ...parsed }));
      }
    } catch {
      /* ignore localStorage read errors */
    }
  }, [houseRulesStorageKey]);

  useEffect(() => {
    reloadLocalSeatTimers();
    reloadLocalHouseRules();
    if (typeof window === 'undefined') return;
    const onStorage = (ev) => {
      if (ev.key === seatTimerStorageKey) reloadLocalSeatTimers();
      if (ev.key === houseRulesStorageKey) reloadLocalHouseRules();
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
    };
  }, [seatTimerStorageKey, houseRulesStorageKey, reloadLocalSeatTimers, reloadLocalHouseRules]);

  useEffect(() => {
    if (table?.house_rules && typeof table.house_rules === 'object' && !Array.isArray(table.house_rules)) {
      setHouseRules((prev) => ({ ...prev, ...table.house_rules }));
    }
  }, [table?.house_rules]);

  useEffect(() => {
    setTimerNowMs(Date.now());
    const tick = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setTimerNowMs(Date.now());
    }, 1000);
    return () => clearInterval(tick);
  }, []);

  useCommanderSync(
    effectiveVenueId,
    () => {
      fetchTable();
      fetchTabletSync();
      reloadLocalSeatTimers();
      reloadLocalHouseRules();
    },
    {
      entities: ['tables', 'games', 'dealers', 'tournaments', 'floor_calls', 'sessions'],
      poll: { fastMs: 10000, slowMs: 180000 }
    }
  );

  // Instant <1s cage-to-tablet & cross-table Realtime Broadcast subscription
  useEffect(() => {
    if (!effectiveVenueId || !tableNumber) return undefined;
    const unsub = subscribeTableSync(supabase, effectiveVenueId, tableNumber, (payload) => {
        const evt = String(payload?.event_type || payload?.reason || '');
        if (evt === 'device_revoked') {
          if (isPreview) return;
          const localDeviceId = extractLocalDeviceId(getDeviceCredential(effectiveVenueId, tableNumber));
          if (!matchesDeviceRevokePayload(payload, { tableNumber, localDeviceId })) return;
          wipeLocalDealerStateRef.current?.({
            reason: payload?.reason || 'Tablet Unpaired - Scan Or Enter Manager PIN',
            reassignedToTable: payload?.reassigned_to_table ?? null,
            triggerRevokedGuard: true,
          });
          return;
        }
        if (evt === 'fleet_power_mode') {
          if (isPreview) return;
          if (!matchesFleetPowerPayload(payload, tableNumber)) return;
          const nextMode = String(payload?.mode || '').toLowerCase();
          if (nextMode === 'dim' || nextMode === 'wake') {
            setPowerModeCommand({ mode: nextMode, ts: Date.now() });
          }
          return;
        }
        fetchTable();
        fetchTabletSync();
      },
      {
        onStatusChange: (nextStatus) => setSyncStatus(nextStatus),
      }
    );
    return () => {
      unsub();
    };
  }, [effectiveVenueId, tableNumber, isPreview, fetchTable, fetchTabletSync]);

  // Escape closes the topmost dialog (QA wave 2 A18).
  useEscapeToClose([
    [pinModalOpen, () => setPinModalOpen(false)],
    [pingActive, dismissPing],
    [auditDrawerOpen, () => { setAuditDrawerOpen(false); setAuditStaffSession(null); }],
    [batchVerifyOpen, () => setBatchVerifyOpen(false)],
    [chipCountModalOpen, () => setChipCountModalOpen(false)],
    [dealerPushMenu, () => setDealerPushMenu(false)],
    [restoreConfirm, () => setRestoreConfirm(null)],
    [tdNotice, () => setTdNotice(null)],
    [confirmRemoveAll, () => setConfirmRemoveAll(false)],
    [chipEntryPlayer, () => setChipEntryPlayer(null)],
    [movePlayerFor, () => setMovePlayerFor(null)],
    [seatMovePicker, () => setSeatMovePicker(null)],
    [emptySeatAction, () => setEmptySeatAction(null)],
    [tournamentActionPlayer, () => { setBountyPickerActive(false); setTournamentActionPlayer(null); }],
    [highHandModal, () => setHighHandModal(false)],
    [cashMoveSeatFor, () => setCashMoveSeatFor(null)],
    [addTimePlayer, () => setAddTimePlayer(null)],
    [scannerOpen, () => closeScanner()],
  ]);

  // Store last sync timestamp for drift-free countdown
  const lastSyncRef = useRef(0);
  const serverSnapshotRef = useRef({});
  const playerSnapshotKey = seatedPlayers
    .map((p) => `${p.session_id || p.seat_number}:${p.seat_number}:${p.time_remaining ?? ''}:${p.session_status || p.status || ''}`)
    .join(',');

  // When seatedPlayers updates from server (including time top-ups or pause/resume),
  // snapshot the fresh server values + timestamp so the 1s ticker never reverts them.
  useEffect(() => {
    lastSyncRef.current = Date.now();
    const snapshot = {};
    seatedPlayers.forEach(p => {
      if (p.time_remaining !== null && p.time_remaining !== undefined) {
        snapshot[p.seat_number] = p.time_remaining;
      }
    });
    serverSnapshotRef.current = snapshot;
  }, [seatedPlayers, playerSnapshotKey]);

  // Drift-free countdown ticker - freezes individual seats when paused or on meal break
  const [displayPlayers, setDisplayPlayers] = useState([]);
  useEffect(() => {
    const ticker = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const elapsed = Math.floor((Date.now() - lastSyncRef.current) / 1000);
      setDisplayPlayers(seatedPlayers.map(p => {
        const st = p.session_status || p.status || 'active';
        const isFrozen = st === 'paused' || st === 'meal_break';
        const serverTime = serverSnapshotRef.current[p.seat_number];
        if (serverTime !== undefined) {
          return { ...p, time_remaining: isFrozen ? Math.max(0, serverTime) : Math.max(0, serverTime - elapsed) };
        }
        return p;
      }));
    }, 1000);
    setDisplayPlayers(seatedPlayers);
    return () => clearInterval(ticker);
  }, [seatedPlayers]);

  // Break timer
  useEffect(() => {
    if (!breakTimer) return;
    const i = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setBreakSeconds(Math.floor((Date.now() - breakTimer) / 1000));
    }, 1000);
    return () => clearInterval(i);
  }, [breakTimer]);

  // Tournament level countdown - ticks locally off the anchor set by fetchTable.
  // A paused clock holds its value instead of counting down.
  useEffect(() => {
    if (!tournamentMode) return;
    const i = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const a = clockAnchorRef.current;
      if (a.remaining === null || a.remaining === undefined) { setLevelRemaining(null); return; }
      if (!a.running) { setLevelRemaining(a.remaining); return; }
      const elapsed = Math.floor((Date.now() - a.at) / 1000);
      setLevelRemaining(Math.max(0, a.remaining - elapsed));
    }, 1000);
    return () => clearInterval(i);
  }, [tournamentMode]);

  // Live 5s Hand-For-Hand synchronization poll for tournament tables
  const activeTournamentId = tournamentMode?.tournament_id || null;
  const isDealerH4hActive = Boolean(
    tournamentMode && (
      tournamentMode.hand_for_hand
      || String(tournamentMode.status || '').toLowerCase() === 'hand_for_hand'
      || h4hState?.active
    )
  );
  useEffect(() => {
    if (!activeTournamentId || !isDealerH4hActive) return;
    const poll = setInterval(async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const res = await createDealerFetch()(`/api/commander/tournaments/${activeTournamentId}/hand-for-hand`);
        if (!res.ok) return;
        const json = await readJson(res);
        if (json?.success) setH4hState(apiData(json));
      } catch { /* non-fatal */ }
    }, 5000);
    return () => clearInterval(poll);
  }, [activeTournamentId, isDealerH4hActive, createDealerFetch]);

  const toggleDealerHandForHand = async () => {
    if (isPreview || !activeTournamentId || h4hBusy) return;
    const parsedTableNum = parseInt(tableNumber, 10);
    if (!Number.isInteger(parsedTableNum) || parsedTableNum <= 0) return;
    const completedList = asArray(h4hState?.completed_tables).map((t) => Number(t));
    const isCurrentlyComplete = completedList.includes(parsedTableNum);
    const nextAction = isCurrentlyComplete ? 'table_in_progress' : 'table_complete';
    setH4hBusy(true);
    try {
      const res = await createDealerFetch()(`/api/commander/tournaments/${activeTournamentId}/hand-for-hand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: nextAction, table_number: parsedTableNum })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: apiMessage(json, 'Failed To Update Hand-For-Hand Status.') });
        return;
      }
      const nextData = apiData(json);
      setH4hState(nextData);
      broadcastChange('tournaments');
      setToast({
        type: 'success',
        text: nextAction === 'table_complete'
          ? `Table ${parsedTableNum} Marked Hand Complete`
          : `Table ${parsedTableNum} Reverted To Hand In Progress`
      });
    } catch (err) {
      console.warn('Dealer H4H toggle failed:', err);
      setToast({ type: 'error', text: 'Failed To Update Hand-For-Hand Status.' });
    } finally {
      setH4hBusy(false);
    }
  };

  useEffect(() => {
    setNfcSupported(isWebNfcSupported());
    return () => {
      if (stopNfcRef.current) {
        try { stopNfcRef.current(); } catch { /* ignore */ }
        stopNfcRef.current = null;
      }
    };
  }, []);

  const stopNfc = () => {
    if (stopNfcRef.current) {
      try { stopNfcRef.current(); } catch { /* ignore */ }
      stopNfcRef.current = null;
    }
    setNfcListening(false);
  };

  const [cameraFacingMode, setCameraFacingMode] = useState(() => getPreferredTabletCameraFacing('user'));

  const openScanner = (seatNum, { tournamentScan = false } = {}) => {
    setTournamentPlayerScanMode(Boolean(tournamentScan));
    setDealerScanMode(false);
    cameraFailedRef.current = false; setCameraFailed(false); scanLoadingRef.current = false;
    setTargetSeat(seatNum); setScannerOpen(true); setScanError(''); setScannedMember(null); setManualCode('');
  };
  const closeScanner = () => {
    stopCamera(); stopNfc(); setScannerOpen(false); setTargetSeat(null); setScannedMember(null); setScanError(''); setManualCode(''); setDealerScanMode(false); setTournamentPlayerScanMode(false);
  };

  // Set the moment a scan is sent and cleared once its answer is on screen.
  const scanLoadingRef = useRef(false);
  useEffect(() => { scanLoadingRef.current = scanLoading; }, [scanLoading]);
  const scanCodeInputRef = useRef(null);
  const cameraFailedRef = useRef(false);
  const [cameraFailed, setCameraFailed] = useState(false);

  const scannerModeRef = useRef({ dealerScanMode: false, tournamentPlayerScanMode: false, tournamentMode: null, targetSeat: null });
  scannerModeRef.current = { dealerScanMode, tournamentPlayerScanMode, tournamentMode, targetSeat };

  const submitScannedPayload = (raw) => {
    const normalized = seatScanCode(raw);
    if (!normalized || scanLoadingRef.current) return;
    if (isPreview) {
      setScanError('Preview Mode. Open This Table On Its Own Tablet To Scan Anyone In.');
      return;
    }
    scanLoadingRef.current = true; // a second scan before the next render is dropped, not sent
    setManualCode(normalized);
    lastAutoManualRef.current = normalized;
    const cur = scannerModeRef.current;
    if (cur.dealerScanMode || isStaffBadgeScan(classifyHardwareScan(normalized))) {
      dealerScanIn(normalized);
    } else if (cur.tournamentPlayerScanMode || cur.tournamentMode || isTournamentReceiptCode(normalized)) {
      // A receipt scanned at a cash table goes here too: the server answers
      // with the table the player should go to, not "Member Not Found".
      tournamentPlayerScanIn(normalized, cur.targetSeat);
    } else {
      lookupMember(normalized);
    }
  };
  const submitScannedPayloadRef = useRef(submitScannedPayload);
  submitScannedPayloadRef.current = submitScannedPayload;

  const startNfcTap = () => {
    if (!isWebNfcSupported()) {
      setScanError('NFC Card Reading Is Not Supported On This Device.');
      return;
    }
    stopCamera();
    stopNfc();
    setScanError('');
    setScannedMember(null);
    setNfcListening(true);
    stopNfcRef.current = startNfcScan(
      (code) => {
        stopNfc();
        submitScannedPayload(code);
      },
      (err) => {
        setNfcListening(false);
        setScanError(err?.message || 'NFC Scan Failed. Try Again Or Enter Code Manually.');
      }
    );
  };

  const dealerCameraSessionRef = useRef(0);
  const dealerCameraStartMsRef = useRef(0);
  const dealerMountedRef = useRef(true);
  useEffect(() => {
    dealerMountedRef.current = true;
    import('../../../src/lib/commander/registerQrFallback')
      .then((m) => m.prewarmQrDecoderOnIdle?.())
      .catch(() => {});
    return () => {
      dealerMountedRef.current = false;
      dealerCameraSessionRef.current += 1;
    };
  }, []);

  const startCamera = async (preferredFacing) => {
    const targetFacing = preferredFacing || cameraFacingMode;
    stopCamera();
    const sessionId = ++dealerCameraSessionRef.current;
    const gen = ++cameraGenRef.current;
    const isRetry = cameraFailedRef.current;
    cameraFailedRef.current = false;
    setCameraFailed(false);
    setScanError(''); setScannedMember(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      cameraFailedRef.current = true;
      setCameraFailed(true);
      setScanError(cameraFailureText('Camera Access Is Unavailable On This Device. Enter Member Code Or QR Below.', isRetry));
      return;
    }
    try {
      const stream = await acquireTabletCameraStream(targetFacing);
      if (!mountedRef.current || !dealerMountedRef.current || !scannerOpenRef.current || cameraGenRef.current !== gen || dealerCameraSessionRef.current !== sessionId) {
        try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
        return;
      }
      streamRef.current = stream;
      dealerCameraStartMsRef.current = Date.now();
      const videoTrack = stream.getVideoTracks?.()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (mountedRef.current && dealerMountedRef.current && scannerOpenRef.current && streamRef.current === stream) {
            stopCamera();
            setScanError('Camera Stream Interrupted. Tap Open Camera To Resume Or Enter Code Manually Below.');
          }
        };
      }
      const [{ ensureQrFallbackInstalled }, { decodeQrFromSource }] = await Promise.all([
        import('../../../src/lib/commander/registerQrFallback'),
        import('../../../src/lib/commander/qrDecode'),
      ]);
      if (!mountedRef.current || !dealerMountedRef.current || !scannerOpenRef.current || cameraGenRef.current !== gen || dealerCameraSessionRef.current !== sessionId) {
        try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
        if (streamRef.current === stream) streamRef.current = null;
        return;
      }
      ensureQrFallbackInstalled();
      detectorRef.current = decodeQrFromSource;
      streamRef.current = stream;
      setScanning(true);
    } catch (err) {
      if (mountedRef.current && dealerMountedRef.current && cameraGenRef.current === gen && dealerCameraSessionRef.current === sessionId) {
        cameraFailedRef.current = true;
        setCameraFailed(true);
        setScanError(cameraFailureText(formatCameraError(err, { manualHint: 'Scan Or Type The Code Below.' }), isRetry));
      }
    }
  };

  const stopCamera = () => {
    cameraGenRef.current += 1;
    dealerCameraSessionRef.current += 1;
    if (animFrameRef.current) { clearTimeout(animFrameRef.current); animFrameRef.current = null; }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try { t.onended = null; } catch { /* ignore */ }
        try { t.stop(); } catch { /* ignore */ }
      });
      streamRef.current = null;
    }
    if (videoRef.current) { videoRef.current.srcObject = null; }
    setScanning(false);
  };

  const detectQR = () => {
    if (!videoRef.current || !streamRef.current) return;
    if (animFrameRef.current) { clearTimeout(animFrameRef.current); animFrameRef.current = null; }
    const delay = computeAdaptiveScanDelayMs(Date.now() - dealerCameraStartMsRef.current, {
      hidden: typeof document !== 'undefined' && document.hidden,
    });
    if (delay === null) {
      animFrameRef.current = setTimeout(detectQR, 600);
      return;
    }
    if (videoRef.current.readyState < 2 || typeof detectorRef.current !== 'function') {
      animFrameRef.current = setTimeout(detectQR, delay);
      return;
    }
    const activeSession = dealerCameraSessionRef.current;
    detectorRef.current(videoRef.current).then(decoded => {
      if (!streamRef.current || !dealerMountedRef.current || dealerCameraSessionRef.current !== activeSession) return;
      const rawValue = decoded?.ok ? decoded.value : '';
      if (rawValue) {
        const normalized = seatScanCode(rawValue);
        if (normalized) {
          stopCamera();
          stopNfc();
          submitScannedPayloadRef.current(normalized);
          return;
        }
      }
      if (streamRef.current && dealerCameraSessionRef.current === activeSession) {
        animFrameRef.current = setTimeout(detectQR, delay);
      }
    }).catch(() => {
      if (streamRef.current && dealerCameraSessionRef.current === activeSession) {
        animFrameRef.current = setTimeout(detectQR, Math.max(delay, 220));
      }
    });
  };

  // Keep latest camera callbacks & modal state in refs so visibilitychange never uses stale closures
  const startCameraRef = useRef(startCamera);
  startCameraRef.current = startCamera;
  const stopCameraRef = useRef(stopCamera);
  stopCameraRef.current = stopCamera;
  const scannedMemberRef = useRef(scannedMember);
  scannedMemberRef.current = scannedMember;

  // Attach MediaStream reliably once <video> mounts after setScanning(true)
  useEffect(() => {
    if (!scanning || !streamRef.current || !videoRef.current) return undefined;
    let cancelled = false;
    const attachSession = dealerCameraSessionRef.current;
    const videoEl = videoRef.current;
    videoEl.srcObject = streamRef.current;
    videoEl.play().catch(() => {}).finally(() => {
      if (!cancelled && streamRef.current && dealerCameraSessionRef.current === attachSession) detectQR();
    });
    return () => { cancelled = true; };
  }, [scanning, cameraFacingMode]);

  // Auto-start the tablet camera as soon as the Sit Player scanner opens + recover tracks after iPad sleep
  useEffect(() => {
    if (!scannerOpen || scannedMember || scanLoading) return undefined;
    startCameraRef.current();
    const onVisibility = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        stopCameraRef.current();
      } else if (document.visibilityState === 'visible' && !scannedMemberRef.current && !scanLoadingRef.current) {
        startCameraRef.current();
      }
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      stopCameraRef.current();
    };
  }, [scannerOpen]);

  // The code field is ready on open and again after a refusal.
  useEffect(() => {
    if (scannerOpen && !scannedMember && !scanLoading) focusScanField(scanCodeInputRef.current);
  }, [scannerOpen, scannedMember, scanLoading, scanError]);

  // Auto-submit structured QR codes typed into manualCode without Enter suffix
  const lastAutoManualRef = useRef('');
  useEffect(() => {
    if (!scannerOpen || scannedMember || scanLoading) return undefined;
    const trimmed = manualCode.trim();
    if (!trimmed) {
      lastAutoManualRef.current = '';
      return undefined;
    }
    if (trimmed === lastAutoManualRef.current) return undefined;
    lastAutoManualRef.current = ''; // new text: the same card may be scanned again
    const code = autoSubmitSeatCode(trimmed);
    if (!code) return undefined;
    const t = setTimeout(() => {
      lastAutoManualRef.current = trimmed;
      stopCamera();
      stopNfc();
      submitScannedPayloadRef.current(code);
    }, 260);
    return () => clearTimeout(t);
  }, [scannerOpen, scannedMember, scanLoading, manualCode]);

  // Hardware USB/Bluetooth QR wedge support on Dealer Tablet (both via PowerHost event and standalone wedge)
  // Uses submitScannedPayloadRef so dealerScanMode / tournamentMode never stale-close.
  useEffect(() => {
    if (!scannerOpen) return undefined;
    const handleParsed = (parsed) => {
      // This window is waiting for a scan, so every code gets an answer here.
      const scan = hardwareSeatScan(parsed);
      if (!scan) return false;
      if (scanLoadingRef.current) return true;
      if (scan.refusal) { setScanError(scan.refusal); return true; }
      stopCamera();
      stopNfc();
      submitScannedPayloadRef.current(scan.code);
      return true;
    };
    const onHardwareScan = (event) => {
      if (handleParsed(event?.detail)) event.preventDefault();
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    let detachWedge = window.__commanderPowerHostActive
      ? () => {}
      : attachWindowHardwareWedge({ onScan: handleParsed });
    const onPowerHostReady = () => {
      detachWedge();
      detachWedge = () => {};
    };
    window.addEventListener('commander-power-host-ready', onPowerHostReady);
    return () => {
      window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
      window.removeEventListener('commander-power-host-ready', onPowerHostReady);
      detachWedge();
    };
  }, [scannerOpen]);

  // Wave 4 Parity: Zero-click background Dealer Badge push-in (STAFF- / DLR- / EMP-), strictly modal-guarded
  const bgDealerScanBusyRef = useRef(false);
  const handleBackgroundDealerBadge = useCallback(async (rawCode) => {
    if (isPreview || !tableNumber || bgDealerScanBusyRef.current) return;
    const code = String(rawCode || '').trim();
    if (!code) return;
    bgDealerScanBusyRef.current = true;
    try {
      const vid = effectiveVenueIdRef.current || '';
      const res = await createDealerFetch(vid)('/api/commander/tables/dealer-scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qr_code: code,
          table_number: parseInt(tableNumber, 10),
          ...(vid ? { venue_id: vid } : {}),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: apiError(json, 'Dealer Badge Scan Failed') });
        return;
      }
      const d = apiData(json);
      const summary = d.handoff_summary || {};
      const dealerName = d.dealer_name || d.dealer?.name || 'Dealer';
      breakDealerIdRef.current = null;
      setBreakTimer(null);
      setBreakSeconds(0);
      if (d.dealer) setCurrentDealer(d.dealer);
      setDealerHandoffBanner({
        dealerName,
        downNumber: summary.down_number ?? d.down_number ?? 1,
        mealBreaks: Number(summary.meal_breaks || 0),
        pendingVerifyCount: Number(summary.pending_verify_count || 0),
        openFloorCalls: Number(summary.open_floor_calls || 0),
        incomingHolds: Number(summary.incoming_holds || 0),
      });
      setToast({ type: 'success', text: `Dealer Push-In: ${dealerName}` });
      broadcastChange('dealers');
      broadcastChange('tables');
      fetchTableRef.current?.();
      fetchTabletSyncRef.current?.();
    } catch {
      setToast({ type: 'error', text: 'Connection Error - Dealer Badge Scan Failed' });
    } finally {
      bgDealerScanBusyRef.current = false;
    }
  }, [isPreview, tableNumber, createDealerFetch]);

  const anyDealerModalOpen = Boolean(
    scannerOpen
    || pinModalOpen
    || screenLocked
    || addTimePlayer
    || cashMoveSeatFor
    || highHandModal
    || tournamentActionPlayer
    || chipEntryPlayer
    || movePlayerFor
    || emptySeatAction
    || seatMovePicker
    || tdNotice
    || restoreConfirm
    || confirmRemoveAll
    || dealerPushMenu
    || batchVerifyOpen
    || chipCountModalOpen
    || auditDrawerOpen
    || pingActive
    || revokedState.revoked
  );
  const anyDealerModalOpenRef = useRef(false);
  anyDealerModalOpenRef.current = anyDealerModalOpen;

  useEffect(() => {
    if (isPreview || typeof window === 'undefined' || !router.isReady || !tableNumber) return undefined;
    const handleBackgroundScan = (parsed) => {
      if (anyDealerModalOpenRef.current) return false;
      if (isStaffBadgeScan(parsed)) {
        const code = parsed.code || parsed.raw;
        if (!code) return false;
        handleBackgroundDealerBadge(code);
        return true;
      }
      // Hands-Free Always-Armed Player QR Seat-In (no modal tap required)
      const isTicket = isTournamentReceiptCode(parsed?.raw);
      if (isMemberCardScan(parsed) || isTicket) {
        const code = isTicket ? String(parsed.raw).trim() : (parsed.code || parsed.raw);
        if (!code) return false;
        const vid = resolveVenueId();
        createDealerFetch(vid)('/api/commander/dealer/player-scan-in', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            qr_code: code,
            table_number: parseInt(tableNumber, 10),
            venue_id: vid || undefined,
          }),
        })
          .then((r) => r.json().catch(() => null))
          .then((json) => {
            if (json?.success) {
              const pName = json?.data?.player_name || json?.data?.member_name || 'Player';
              const sNum = json?.data?.seat_number;
              setDealerHandoffBanner({
                dealerName: sNum ? `${pName} Seated (Seat ${sNum})` : `${pName} Checked In`,
                downNumber: null,
              });
              broadcastChange('tables');
            } else {
              setToast({ type: 'error', text: apiError(json, 'Could Not Seat Player') });
            }
          })
          .catch(() => setToast({ type: 'error', text: 'Network Error. Check The Seat, Then Scan Again.' }));
        return true;
      }
      return false;
    };
    const onHardwareEvent = (event) => {
      if (handleBackgroundScan(event?.detail)) event.preventDefault();
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareEvent);
    let detachWedge = null;
    if (!window.__commanderPowerHostActive && !scannerOpen) {
      detachWedge = attachWindowHardwareWedge({ onScan: handleBackgroundScan });
    }
    const onPowerHostReady = () => {
      if (detachWedge) {
        detachWedge();
        detachWedge = null;
      }
    };
    window.addEventListener('commander-power-host-ready', onPowerHostReady);
    return () => {
      window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareEvent);
      window.removeEventListener('commander-power-host-ready', onPowerHostReady);
      if (detachWedge) detachWedge();
    };
  }, [isPreview, router.isReady, tableNumber, scannerOpen, handleBackgroundDealerBadge]);

  // Dealer scan-in handler
  const dealerScanIn = async (qrCode, { confirmReplace = false } = {}) => {
    if (isPreview) return;
    setScanLoading(true); setScanError('');
    try {
      const vid = resolveVenueId();
      const res = await createDealerFetch(vid)('/api/commander/dealer/scan-in', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qr_code: qrCode,
          table_number: parseInt(tableNumber, 10),
          venue_id: vid || undefined,
          guard_recent_swap: true,
          ...(confirmReplace ? { confirm_replace: true } : {}),
        })
      });
      const json = await readJson(res);
      if (res.status === 409 && json?.code === 'RECENT_DEALER_SWAP') {
        const curName = json?.current_dealer_name || 'Current Dealer';
        const secs = json?.seconds_ago || 1;
        setScannerOpen(false);
        setDealerScanMode(false);
        setTdNotice({
          title: `Replace ${curName}?`,
          lines: [json?.error || `${curName} Just Scanned In ${secs}s Ago. Tap Replace To Confirm.`],
          confirmReplaceQr: qrCode,
          confirmReplaceName: curName,
        });
        return;
      }
      if (res.status === 403 && json?.code === 'BADGE_REVOKED') {
        setScanError('This Dealer Badge Was Revoked Or Reissued. Use The Current Printed Badge.');
        return;
      }
      if (!res.ok || !json?.success) {
        setScanError(apiError(json, 'Dealer Scan Failed'));
        return;
      }
      const d = apiData(json);
      breakDealerIdRef.current = null;
      setBreakTimer(null);
      setBreakSeconds(0);
      setCurrentDealer(d.dealer);
      setScannerOpen(false);
      setDealerScanMode(false);
      if (d.push_string_warning) {
        setTdNotice({ title: 'Push String Warning', lines: [d.push_string_warning], canUndoDealerPush: true });
      } else if (d.already_active) {
        setToast({ type: 'success', text: d.message || `${d.dealer?.name || 'Dealer'} Is Already Dealing At Table ${tableNumber}` });
      } else if (d.previous_dealer_ended) {
        setTdNotice({ title: 'Dealer Push-In', lines: [d.message || `${d.dealer?.name || 'Dealer'} Replaced ${d.previous_dealer_ended}`], canUndoDealerPush: true });
      } else {
        setTdNotice({ title: 'Dealer Push-In', lines: [d.message || `${d.dealer?.name || 'Dealer'} Scanned In At Table ${tableNumber}`], canUndoDealerPush: true });
      }
      broadcastChange('dealers');
    } catch { setScanError('Network Error, Try Again'); }
    finally { setScanLoading(false); }
  };

  // Tournament unified QR scan-in: registers + seats + verifies active in one scan
  const tournamentPlayerScanIn = async (qrCode, seatNum) => {
    if (isPreview) return;
    setScanLoading(true); setScanError('');
    try {
      const vid = resolveVenueId();
      const wr = await resilientWrite(
        '/api/commander/dealer/player-scan-in',
        {
          method: 'POST',
          body: {
            qr_code: qrCode,
            table_number: parseInt(tableNumber, 10),
            seat_number: seatNum ? parseInt(seatNum, 10) : null,
            venue_id: vid || undefined,
          },
        },
        {
          actionType: 'player_scan_in',
          label: `Scan In Player - Table ${tableNumber} Seat ${seatNum || ''}`.trim(),
          fetchImpl: createDealerFetch(vid),
          allowOfflineQueue: false,
        }
      );
      if (!wr.ok) {
        const errPayload = wr.data || {};
        if (errPayload.code === 'ALREADY_SEATED_OTHER_TABLE' || errPayload?.error?.code === 'ALREADY_SEATED_OTHER_TABLE') {
          const pName = errPayload.member_name || 'Player';
          const tbl = errPayload.current_table_number;
          const st = errPayload.current_seat_number;
          setScanError(
            tbl
              ? `WRONG TABLE: ${pName} Is Assigned To Table ${tbl}${st ? `, Seat ${st}` : ''}. Direct Player To Table ${tbl}.`
              : apiError(errPayload, wr.error || 'Player Assigned To Another Table')
          );
          return;
        }
        setScanError(apiError(wr.data, wr.error || 'Tournament Scan-In Failed'));
        return;
      }
      const d = apiData(wr.data);
      const name = d.player_name || d.entry?.player_name || 'Player';
      const seatedAt = d.seat_number || d.entry?.seat_number || seatNum;
      const isNewlyRegistered = d.already_registered === false || d.action === 'registered_and_seated';
      const scanToastText = isNewlyRegistered
        ? `${name} Registered & Verified At Seat ${seatedAt}`
        : d.action === 'seated_and_verified'
          ? `${name} Seated & Verified At Seat ${seatedAt}`
          : `${name} Verified Active At Seat ${seatedAt}`;
      closeScanner();
      setToast({
        type: 'success',
        text: scanToastText,
      });
      await fetchTable();
      broadcastChange('tables');
      broadcastChange('tournaments');
    } catch {
      setScanError('Network Error, Try Again');
    } finally {
      setScanLoading(false);
    }
  };

  // Tournament: One-tap dealer verification of cage-registered seated player (with offline queue fallback)
  const verifyTournamentPlayer = async (player) => {
    if (isPreview || !player) return;
    const tournId = player.tournament_id || tournamentMode?.tournament_id;
    const entryId = player.entry_id || player.id;
    if (!tournId || !entryId || verifyingEntriesRef.current.has(entryId)) return;
    verifyingEntriesRef.current.add(entryId);
    setVerifyingEntryId(entryId);
    const vid = resolveVenueId();
    const idempotencyKey = createTabletIdempotencyKey();
    const verifyUrl = `/api/commander/tournaments/${encodeURIComponent(tournId)}/entries/${encodeURIComponent(entryId)}/verify`;
    const verifyBody = {
      table_number: parseInt(tableNumber, 10),
      seat_number: player.seat_number,
      method: 'dealer_tap',
    };
    const queueOfflineVerify = () => {
      enqueueTabletAction(vid, tableNumber, {
        actionType: 'verify',
        url: verifyUrl,
        method: 'POST',
        body: verifyBody,
        entryId,
        seatNumber: player.seat_number,
        idempotencyKey,
        label: player.seat_number != null
          ? `Verify Seat ${player.seat_number} - Table ${tableNumber}`
          : `Verify Seat - Table ${tableNumber}`,
      });
      refreshOfflineQueueState();
      setTournamentActionPlayer((cur) => (
        cur && (cur.entry_id || cur.id) === entryId ? null : cur
      ));
      setToast({
        type: 'success',
        text: `Offline - ${player.player_name || 'Player'} Verification Queued`,
      });
    };
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        queueOfflineVerify();
        return;
      }
      const res = await createDealerFetch(vid)(verifyUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(verifyBody),
      });
      if (isTabletNetworkError(null, res)) {
        queueOfflineVerify();
        return;
      }
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setToast({ type: 'error', text: apiError(json, 'Failed To Verify Player.') });
        return;
      }
      setTournamentActionPlayer((cur) => (
        cur && (cur.entry_id || cur.id) === entryId ? null : cur
      ));
      setToast({
        type: 'success',
        text: `${player.player_name || 'Player'} Verified Active`,
      });
      broadcastChange('tournaments');
      broadcastChange('tables');
      await fetchTable();
    } catch (err) {
      if (isTabletNetworkError(err)) {
        queueOfflineVerify();
        return;
      }
      console.warn('Verify player error:', err);
      setToast({ type: 'error', text: 'Failed To Verify Player. Please Try Again.' });
    } finally {
      verifyingEntriesRef.current.delete(entryId);
      setVerifyingEntryId((cur) => (cur === entryId ? '' : cur));
    }
  };

  // Wave 4: In-Seat Rebuy / Add-On Runner Ticket
  const requestTournamentRunner = async (player, requestType) => {
    if (isPreview || !tournamentMode || !player) return;
    const entryId = player.entry_id || player.id;
    if (!entryId) return;
    const key = `${entryId}:${requestType}`;
    setRunnerBusyKey(key);
    try {
      const vid = resolveVenueId();
      const res = await createDealerFetch(vid)(
        `/api/commander/tournaments/${encodeURIComponent(tournamentMode.tournament_id)}/entries/${encodeURIComponent(entryId)}/runner-request`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            request_type: requestType,
            table_number: parseInt(tableNumber, 10),
            seat_number: player.seat_number,
            notes: `${requestType === 'addon_runner' ? 'Add-On' : 'Rebuy'} Runner Requested For ${player.player_name || 'Player'} Seat ${player.seat_number}`,
          }),
        }
      );
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: apiMessage(json, 'Runner Request Failed.') });
        return;
      }
      const d = apiData(json);
      if (d?.request) {
        setRunnerRequests((prev) => {
          const exists = prev.some((r) => String(r.id) === String(d.request.id));
          return exists ? prev : [d.request, ...prev];
        });
      }
      setToast({
        type: 'success',
        text: d?.deduplicated
          ? `${requestType === 'addon_runner' ? 'Add-On' : 'Rebuy'} Runner Already Requested`
          : `${requestType === 'addon_runner' ? 'Add-On' : 'Rebuy'} Runner Dispatched To Seat ${player.seat_number}`,
      });
      broadcastChange('tournaments');
      broadcastChange('tables');
      fetchTabletSync();
    } catch {
      setToast({ type: 'error', text: 'Network Error - Runner Request Failed.' });
    } finally {
      setRunnerBusyKey('');
    }
  };

  // Wave 4: Incoming Seat Hold Actions (Arrived / Release)
  const handleSeatHoldAction = async (hold, action) => {
    if (isPreview || !hold || holdActionBusyKey) return;
    const key = `${hold.seat_number}:${action}`;
    setHoldActionBusyKey(key);
    try {
      const vid = resolveVenueId();
      const res = await createDealerFetch(vid)('/api/commander/floor/seat-hold-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          waitlist_id: hold.waitlist_id || hold.id,
          table_number: parseInt(tableNumber, 10),
          seat_number: Number(hold.seat_number),
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: apiMessage(json, 'Seat Hold Update Failed.') });
        return;
      }
      setToast({
        type: 'success',
        text: action === 'hold_arrived'
          ? `${hold.player_name || 'Player'} Seated At Seat ${hold.seat_number}`
          : `Seat ${hold.seat_number} Hold Released`,
      });
      broadcastChange('tables');
      broadcastChange('waitlist');
      await fetchTable();
      fetchTabletSync();
    } catch {
      setToast({ type: 'error', text: 'Network Error - Try Again.' });
    } finally {
      setHoldActionBusyKey('');
    }
  };

  // Wave 4: Print Move Slip for Outgoing Move Orders
  const handlePrintMoveSlip = async (order) => {
    if (!order || printingMoveId) return;
    const orderKey = String(order.id || `${order.from_seat}-${order.to_table}-${order.to_seat}`);
    setPrintingMoveId(orderKey);
    try {
      const receiptConfig = {
        venueName: clubName || 'Club Commander',
        venueLogoUrl: venueReceiptLogo,
        title: 'TABLE MOVE SLIP',
        highlightBoxes: [
          { label: 'TO TABLE', value: String(order.to_table ?? '--') },
          { label: 'SEAT', value: String(order.to_seat ?? '--') },
        ],
        lines: [
          { label: 'Player', value: order.player_name || 'Player' },
          { label: 'From', value: `Table ${order.from_table || tableNumber} Seat ${order.from_seat}` },
          { label: 'Destination', value: `Table ${order.to_table} Seat ${order.to_seat}` },
          { label: 'Printed', value: new Date().toLocaleTimeString() },
        ],
        footer: ['Present Slip To Destination Dealer'],
      };
      const [printerMod, templateMod] = await Promise.all([
        import('../../../src/lib/commander/escposPrinter'),
        import('../../../src/lib/commander/receiptTemplates'),
      ]);
      const verifyUrl = templateMod.resolveSeatSlipVerificationUrl(order.seat_slip_reference);
      const bytes = printerMod.buildEscPosReceipt({
        ...receiptConfig,
        ...(verifyUrl ? { qrCode: verifyUrl, qrCaption: 'Staff: Scan To Check Current Seat' } : {}),
      });
      if (!printerMod.isThermalPrinterConnected()) {
        await printerMod.tryReconnectThermalPrinter?.();
      }
      const printRes = printerMod.isThermalPrinterConnected()
        ? await printerMod.printEscPosReceipt(bytes)
        : { printed: false };
      if (printRes?.printed) {
        setToast({ type: 'success', text: `Move Slip Printed For ${order.player_name || 'Player'}` });
      } else if (typeof templateMod.printSeatChangeCards === 'function') {
        templateMod.printSeatChangeCards([{
          venue_name: clubName || 'Club Commander',
          venue_logo_url: venueReceiptLogo,
          player_name: order.player_name || 'Player',
          from_table: order.from_table || parseInt(tableNumber, 10),
          from_seat: order.from_seat,
          to_table: order.to_table,
          to_seat: order.to_seat,
          seat_slip_reference: order.seat_slip_reference,
        }]);
        setToast({ type: 'success', text: 'Move Slip Sent To Printer' });
      } else if (typeof window !== 'undefined' && typeof window.print === 'function') {
        window.print();
      }
    } catch {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        try { window.print(); } catch { /* ignore */ }
      }
      setToast({ type: 'error', text: 'Could Not Print Move Slip.' });
    } finally {
      setPrintingMoveId('');
    }
  };

  const lookupMember = async (qrCode) => {
    setScanLoading(true); setScanError('');
    try {
      const res = await createDealerFetch()('/api/commander/dealer/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qr_code: qrCode, table_number: parseInt(tableNumber, 10) })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) throw new Error(apiMessage(json, 'Member Not Found'));
      const d = apiData(json);
      if (d.venue_type) setVenueType(d.venue_type);
      setScannedMember(d);
    } catch (err) { setScanError(err.message); }
    finally { setScanLoading(false); }
  };

  const seatPlayer = async () => {
    if (isPreview || !scannedMember || !targetSeat) return;
    setScanLoading(true);
    try {
      const res = await createDealerFetch()('/api/commander/dealer/seat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member_id: scannedMember.member.id,
          table_number: parseInt(tableNumber, 10),
          seat_number: targetSeat,
          time_minutes: scannedMember.time_balance_minutes || 0
        })
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) throw new Error(apiMessage(json, 'Failed To Seat Player'));
      closeScanner(); await fetchTable();
      broadcastChange('tables');
    } catch (err) { setScanError(err.message); }
    finally { setScanLoading(false); }
  };

  const openDealerPinModal = useCallback((purpose = 'unlock', actionLabel = '') => {
    setDealerPinPurpose(purpose);
    setDealerPinActionLabel(actionLabel);
    setUnlockPin('');
    setUnlockPinError('');
    if (purpose === 'unlock') {
      setScreenLocked(true);
    } else {
      setPinModalOpen(true);
    }
  }, []);

  const maybePromptStaffPinOnAuthError = useCallback((res, json, actionLabel) => {
    if (!res || (res.status !== 401 && res.status !== 403)) return false;
    if (revokedSyncRef.current || revokedStateRef.current?.revoked) return false;
    if (json?.revoked || json?.code === 'device_revoked' || json?.error?.code === 'device_revoked') return false;
    if (getStaffSession()) return false;
    setToast({ type: 'error', text: `Staff PIN Required For ${actionLabel}` });
    openDealerPinModal('staff_action', actionLabel);
    return true;
  }, [openDealerPinModal]);

  const removePlayer = async (player) => {
    if (isPreview || !player) return;
    if (!(player.is_untimed_seat ? player.occupancy_id : player.session_id)) {
      setToast({ type: 'error', text: 'Player Changed. Reopen The Player Menu And Try Again.' });
      return;
    }
    setRemovingPlayer(true);
    try {
      const dFetch = createDealerFetch();
      // A player seated from the waitlist holds a seat with no time-billing
      // session; retain the selected occupancy even if the live roster changes.
      const res = player.is_untimed_seat
        ? await dFetch('/api/commander/dealer/player-unseat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            table_number: player.table_number || parseInt(tableNumber, 10), seat_number: player.seat_number,
            venue_id: effectiveVenueId || undefined, expected_occupancy_id: player.occupancy_id,
          }),
        })
        : await dFetch(`/api/commander/dealer/sessions/${player.session_id}/end`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expected_session_id: player.session_id }),
        });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (maybePromptStaffPinOnAuthError(res, json, 'Remove Player')) return;
        setToast({ type: 'error', text: apiMessage(json, 'Failed To Remove Player.') });
        return;
      }
      const d = apiData(json);
      setAddTimePlayer(null);
      setCashMoveSeatFor(null);
      setToast({
        type: 'success',
        text: d.unused_minutes_returned > 0
          ? `Player Removed · ${d.unused_minutes_returned}m Returned`
          : 'Player Removed From Table'
      });
      await fetchTable();
      broadcastChange('tables');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
    } finally {
      setRemovingPlayer(false);
    }
  };

  const addTime = async () => {
    if (isPreview || !addTimePlayer) return;
    setAddingTime(true);
    try {
      const mins = parseInt(addTimeMinutes, 10) || 60;
      const res = await createDealerFetch()(`/api/commander/dealer/sessions/${addTimePlayer.session_id}/add-time`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes: mins, expected_session_id: addTimePlayer.session_id })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (maybePromptStaffPinOnAuthError(res, json, 'Add Time')) return;
        setToast({ type: 'error', text: apiMessage(json, 'Failed To Add Time.') });
        return;
      }
      setToast({ type: 'success', text: `Added +${mins} Min For ${addTimePlayer.player_name}` });
      setAddTimePlayer(null);
      await fetchTable();
      broadcastChange('tables');
    } catch (err) {
      console.warn(err);
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
    } finally {
      setAddingTime(false);
    }
  };

  const updateCashChipCount = async (player, chipCount) => {
    if (isPreview) throw new Error('Chip Counts Cannot Be Changed In Preview');
    try {
      const saved = await saveCashChipCount(createDealerFetch(), { venueId: effectiveVenueId, tableNumber, player, chipCount });
      const updateSamePlayer = (rows) => rows.map((candidate) => sameCashSitting(candidate, player) ? { ...candidate, current_chips: saved.current_chips, last_chip_count_at: saved.last_chip_count_at } : candidate);
      setSeatedPlayers(updateSamePlayer);
      setDisplayPlayers(updateSamePlayer);
      broadcastChange('tables');
      fetchTable();
      return saved;
    } catch (error) {
      maybePromptStaffPinOnAuthError({ status: error.status }, error.response, 'Update Chip Count');
      throw error;
    }
  };

  // Cash Seat Lifecycle Controls (Pause / Resume / Meal Break / Missed Blinds / Move Seat)
  const handleCashSessionAction = async (player, action, extra = {}) => {
    if (isPreview || !player) return;
    if (!(player.is_untimed_seat ? player.occupancy_id : player.session_id)) {
      setToast({ type: 'error', text: 'Player Changed. Reopen The Player Menu And Try Again.' });
      return;
    }
    setCashActionBusy(action);
    try {
      const payload = {
        ...extra, table_number: parseInt(tableNumber, 10), seat_number: player.seat_number,
        venue_id: effectiveVenueId || undefined, action,
        expected_session_id: player.is_untimed_seat ? null : player.session_id,
        expected_occupancy_id: player.is_untimed_seat ? player.occupancy_id : null,
      };
      const moveOperation = `cash-move-${tableNumber}-${player.seat_number}`;
      if (action === 'move') {
        delete payload.expected_chip_count;
        payload.request_id = floorOperationKey(effectiveVenueId, moveOperation, payload);
      }
      const res = await createDealerFetch()('/api/commander/dealer/session-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true) {
        setToast({ type: 'error', text: apiMessage(json, 'Seat Action Failed.') });
        return;
      }
      if (action === 'move') finishFloorOperation(effectiveVenueId, moveOperation);
      const d = apiData(json);
      const actionLabels = {
        pause: player.is_untimed_seat ? `${player.player_name} Marked Away` : `${player.player_name} Timer Paused`,
        resume: player.is_untimed_seat ? `${player.player_name} Back In Play` : `${player.player_name} Timer Resumed`,
        meal_break: `${player.player_name} On 30-Min Meal Break`,
        missed_blinds: `Missed Blind #${d.missed_blinds_count || 1} For ${player.player_name}`,
        move: `${player.player_name} Moved To Seat ${d.to_seat || extra.target_seat}`
      };
      setToast({ type: 'success', text: actionLabels[action] || 'Seat Updated' });
      setAddTimePlayer(null);
      setCashMoveSeatFor(null);
      await fetchTable();
      broadcastChange('tables');
    } catch (err) {
      console.warn('Cash session action error:', err);
      setToast({ type: 'error', text: 'Action Failed. Please Try Again.' });
    } finally {
      setCashActionBusy('');
    }
  };

  // Tournament: Bust out a player (with optional bounty eliminator & expected_seat concurrency guard)
  const bustOutPlayer = async (player, { eliminatedByEntryId = null, eliminatedBySeat = null, knockout = null } = {}) => {
    if (isPreview || !tournamentMode) return;
    const entryId = player.entry_id || player.id;
    setBustingOut(player);
    setBountyPickerActive(false);
    try {
      const dFetch = createDealerFetch();
      const parsedTable = parseInt(tableNumber, 10);
      // Use the tournament eliminate API
      const res = await dFetch(`/api/commander/tournaments/${tournamentMode.tournament_id}/eliminate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(knockout || {
          entry_id: entryId,
          finish_position: tournamentMode.players_remaining || 0,
          table_number: parsedTable,
          seat_number: player.seat_number,
          expected_seat: { table: parsedTable, seat: player.seat_number },
          ...(eliminatedByEntryId ? { eliminated_by_entry_id: eliminatedByEntryId, eliminated_by_id: eliminatedByEntryId } : {}),
          ...(eliminatedBySeat ? { eliminated_by_seat: eliminatedBySeat } : {}),
        })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (maybePromptStaffPinOnAuthError(res, json, 'Eliminate Player')) return;
        setToast({ type: 'error', text: apiMessage(json, 'Bust Out Failed.') });
        return;
      }
      // The eliminate response carries floor-level consequences the dealer has
      // to know about: an alternate auto-seated into the freed seat, and a
      // table the server broke on its own (with seat cards already queued at
      // the print station). Discarding them left the floor blind.
      const d = json?.data || {};
      setLastBusted({ entry_id: entryId, player_name: player.player_name, seat_number: player.seat_number });
      const lines = [];
      if (d.finishPosition) lines.push(`Finished In Position ${Number(d.finishPosition).toLocaleString()}.`);
      if (d.payoutAmount > 0 && !d.payoutWriteFailure) lines.push(`Payout ${Number(d.payoutAmount).toLocaleString()}.`);
      if (d.payout_receipt || d.winner_payout_receipt) lines.push('Payout Due Slip Queued At The Print Station.');
      if (d.payout_receipt_warning) lines.push(d.payout_receipt_warning);
      if (d.payoutWriteFailure?.message) lines.push(d.payoutWriteFailure.message);
      if (d.promoted_alternate) {
        lines.push(`Alternate ${d.promoted_alternate.player_name} Was Seated At Table ${d.promoted_alternate.table_number}, Seat ${d.promoted_alternate.seat_number}.`);
      }
      if (d.auto_break && d.auto_break.executed) {
        const ab = d.auto_break;
        const moved = Number(ab.players_moved || 0);
        lines.push(ab.print_job_id
          ? `Table ${ab.break_table} Was Broken, ${moved.toLocaleString()} Card${moved === 1 ? '' : 's'} Queued At The Print Station.`
          : `Table ${ab.break_table} Was Broken, ${moved.toLocaleString()} Player${moved === 1 ? '' : 's'} Moved.`);
      }
      if (lines.length > 0) {
        setTdNotice({ title: `${player.player_name} Busted Out`, lines });
      } else {
        setToast({ type: 'success', text: `${player.player_name} Busted Out.` });
      }
      // Also remove from table session if applicable - non-fatal cleanup.
      // In tournament mode session_id is just the entry_id (set in fetchTable),
      // not a real table session, so skip it; and a failed cleanup must not
      // report the whole bust-out as failed after eliminate already succeeded.
      if (player.session_id && player.session_id !== (player.entry_id || player.id)) {
        const endRes = await dFetch(`/api/commander/dealer/sessions/${player.session_id}/end`, {
          method: 'POST'}).catch(e => console.warn('[App] Handled promise rejection:', e?.message || e));
        if (!endRes || !endRes.ok) console.warn('Session end after bust-out failed (non-fatal)');
      }
      await fetchTable();
      broadcastChange('tables');
      broadcastChange('tournaments');
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Bust Out Failed. Check Console.' }); }
    finally { setBustingOut(null); }
  };

  // Tournament: Rebuy for a seated player
  const rebuyPlayer = async (player) => {
    if (isPreview || !tournamentMode) return;
    const entryId = player.entry_id || player.id;
    setTdBusy('rebuy');
    try {
      const res = await createDealerFetch()(`/api/commander/tournaments/${tournamentMode.tournament_id}/entries/${entryId}/rebuy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (maybePromptStaffPinOnAuthError(res, json, 'Process Rebuy')) return;
        setToast({ type: 'error', text: apiMessage(json, 'Rebuy Failed.') });
        return;
      }
      const d = json?.data || {};
      setToast({
        type: 'success',
        text: `Rebuy ${Number(d.rebuy_number || 1).toLocaleString()} For ${player.player_name}, Now ${Number(d.total_chips || 0).toLocaleString()} Chips.`
      });
      setTournamentActionPlayer(null);
      await fetchTable();
      broadcastChange('tables');
      broadcastChange('tournaments');
      broadcastChange('cashier');
    } catch (err) { console.warn('Rebuy error:', err); setToast({ type: 'error', text: 'Rebuy Failed. Please Check Your Connection And Try Again.' }); }
    finally { setTdBusy(''); }
  };

  // Tournament: Add-On for a seated player (one time only, enforced server-side)
  const addonPlayer = async (player) => {
    if (isPreview || !tournamentMode) return;
    const entryId = player.entry_id || player.id;
    setTdBusy('addon');
    try {
      const res = await createDealerFetch()(`/api/commander/tournaments/${tournamentMode.tournament_id}/entries/${entryId}/addon`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (maybePromptStaffPinOnAuthError(res, json, 'Process Add-On')) return;
        setToast({ type: 'error', text: apiMessage(json, 'Add-On Failed.') });
        return;
      }
      const d = json?.data || {};
      setToast({
        type: 'success',
        text: `Add-On For ${player.player_name}, Now ${Number(d.total_chips || 0).toLocaleString()} Chips.`
      });
      setTournamentActionPlayer(null);
      await fetchTable();
      broadcastChange('tables');
      broadcastChange('tournaments');
      broadcastChange('cashier');
    } catch (err) { console.warn('Add-on error:', err); setToast({ type: 'error', text: 'Add-On Failed. Please Check Your Connection And Try Again.' }); }
    finally { setTdBusy(''); }
  };

  // Tournament: Move a player to another table and seat
  const movePlayerToSeat = async (player, toTable, toSeat) => {
    if (isPreview || !tournamentMode) return;
    const entryId = player.entry_id || player.id;
    setTdBusy('move');
    try {
      const res = await createDealerFetch()(`/api/commander/tournaments/${tournamentMode.tournament_id}/move-player`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entry_id: entryId, to_table: toTable, to_seat: toSeat, expected_seat: { table: Number(player.from_table ?? player.table_number ?? tableNumber), seat: player.seat_number } })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: apiMessage(json, 'Move Failed.') });
        return;
      }
      const m = json?.data?.move || {};
      setToast({
        type: 'success',
        text: `${m.player_name || player.player_name} Moved To Table ${m.to_table || toTable}, Seat ${m.to_seat || toSeat}.`
      });
      setMovePlayerFor(null);
      setSeatMovePicker(null);
      setEmptySeatAction(null);
      setTournamentActionPlayer(null);
      await fetchTable();
      broadcastChange('tables');
      broadcastChange('tournaments');
    } catch (err) { console.warn('Move player error:', err); setToast({ type: 'error', text: 'Move Failed. Please Check Your Connection And Try Again.' }); }
    finally { setTdBusy(''); }
  };

  // Tournament: Seat a waiting alternate into a named seat at this table
  const promoteAlternateToSeat = async (alternate, seatNumber) => {
    if (isPreview || !tournamentMode || !alternate?.entry_id) return;
    setTdBusy('promote');
    try {
      const res = await createDealerFetch()(`/api/commander/tournaments/${tournamentMode.tournament_id}/entries/${alternate.entry_id}/promote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table_number: parseInt(tableNumber), seat_number: seatNumber })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        if (maybePromptStaffPinOnAuthError(res, json, 'Seat Alternate')) return;
        setToast({ type: 'error', text: apiMessage(json, 'Could Not Seat Alternate.') });
        return;
      }
      setToast({ type: 'success', text: json?.data?.message || `${alternate.player_name} Seated At Seat ${seatNumber}.` });
      setEmptySeatAction(null);
      await fetchTable();
      broadcastChange('tables');
      broadcastChange('tournaments');
    } catch (err) { console.warn('Promote alternate error:', err); setToast({ type: 'error', text: 'Could Not Seat Alternate. Please Check Your Connection And Try Again.' }); }
    finally { setTdBusy(''); }
  };

  // Tournament: Undo an accidental bust. A 409 PAYOUT_RECORDED means money is
  // already recorded against the entry - confirm with the floor, then force it.
  const restoreEntry = async (entryId, playerName, force = false) => {
    if (isPreview || !tournamentMode || !entryId) return;
    setTdBusy('restore');
    try {
      const res = await createDealerFetch()(`/api/commander/tournaments/${tournamentMode.tournament_id}/entries/${entryId}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(force ? { force: true } : {})
      });
      const json = await readJson(res);
      if (res.status === 409 && json?.error?.code === 'PAYOUT_RECORDED' && !force) {
        setRestoreConfirm({
          entry_id: entryId,
          player_name: playerName,
          message: apiMessage(json, 'A Payout Is Recorded For This Entry.')
        });
        return;
      }
      if (!res.ok || json?.success === false) {
        if (maybePromptStaffPinOnAuthError(res, json, 'Undo Bust')) return;
        setToast({ type: 'error', text: apiMessage(json, 'Undo Bust Failed.') });
        return;
      }
      setRestoreConfirm(null);
      setLastBusted(null);
      setTournamentActionPlayer(null);
      setTdNotice({
        title: `${playerName} Is Back In`,
        lines: [json?.data?.message || 'Elimination Undone.']
      });
      await fetchTable();
      broadcastChange('tables');
      broadcastChange('tournaments');
    } catch (err) { console.warn('Restore entry error:', err); setToast({ type: 'error', text: 'Undo Bust Failed. Please Check Your Connection And Try Again.' }); }
    finally { setTdBusy(''); }
  };

  // Tournament: Update chip count for a player
  const updatePlayerChips = async () => {
    if (isPreview || chipWriteBusy.current || !chipEntryPlayer || !chipEntryValue || !tournamentMode?.tournament_id) return;
    const entryId = chipEntryPlayer.entry_id || chipEntryPlayer.id;
    if (!entryId || chipEntryPlayer.tournament_id !== tournamentMode.tournament_id) return;
    const chips = Number(chipEntryValue);
    if (!/^\d+$/.test(chipEntryValue) || !Number.isSafeInteger(chips) || chips > 2000000000) {
      setToast({ type: 'error', text: 'Enter A Valid Chip Count.' });
      return;
    }
    chipWriteBusy.current = true;
    setSavingChips(true);
    try {
      const res = await createDealerFetch()(`/api/commander/tournaments/${tournamentMode.tournament_id}/entries/${entryId}/chips`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chips, expected_chips: chipEntryPlayer.current_chips ?? null })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success !== true || apiData(json).entry_id !== entryId || apiData(json).current_chips !== chips) {
        setToast({ type: 'error', text: apiMessage(json, 'Failed To Update Chips.') });
        await fetchTable();
        return;
      }
      setChipEntryPlayer(null);
      setChipEntryValue('');
      await fetchTable();
      broadcastChange('tables');
      broadcastChange('tournaments');
    } catch (err) { console.warn('Update chips error:', err); setToast({ type: 'error', text: 'Failed To Update Chips. Check Console.' }); }
    finally { chipWriteBusy.current = false; setSavingChips(false); }
  };

  // Cash Game: Remove ALL players from this table (supports both timed sessions and untimed seats)
  const removeAllPlayers = async () => {
    if (isPreview) return;
    setRemovingAll(true);
    try {
      const dFetch = createDealerFetch();
      const results = await Promise.all(
        seatedPlayers.map(async (player) => {
          try {
            if (!(player.is_untimed_seat ? player.occupancy_id : player.session_id)) {
              return { ok: false, status: 409, json: null, error: 'Player Changed. Refresh This Table Before Retrying.' };
            }
            const res = player.is_untimed_seat
              ? await dFetch('/api/commander/dealer/player-unseat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  table_number: player.table_number || parseInt(tableNumber, 10),
                  seat_number: player.seat_number,
                  venue_id: effectiveVenueId || undefined,
                  expected_occupancy_id: player.occupancy_id,
                }),
              })
              : await dFetch(`/api/commander/dealer/sessions/${player.session_id}/end`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expected_session_id: player.session_id }),
              });
            const json = await readJson(res);
            return {
              ok: Boolean(res?.ok) && json?.success !== false,
              status: res?.status || 0,
              json,
              error: apiMessage(json, ''),
            };
          } catch {
            return { ok: false, status: 0, json: null, error: '' };
          }
        })
      );
      const succeeded = results.filter((r) => r.ok).length;
      const failed = results.length - succeeded;
      if (succeeded === 0) {
        const authFailure = results.find((r) => r.status === 401 || r.status === 403);
        if (authFailure && maybePromptStaffPinOnAuthError({ status: authFailure.status }, authFailure.json, 'Remove All Players')) {
          return;
        }
        const firstErr = results.find((r) => r.error)?.error;
        setToast({ type: 'error', text: firstErr || 'Failed To Remove Players. Please Try Again.' });
        return;
      }
      setConfirmRemoveAll(false);
      await fetchTable();
      broadcastChange('tables');
      if (failed > 0) {
        setToast({ type: 'error', text: `Removed ${succeeded} Player${succeeded === 1 ? '' : 's'}, Failed To Remove ${failed}.` });
      } else {
        setToast({ type: 'success', text: `Removed All ${succeeded} Player${succeeded === 1 ? '' : 's'} From Table ${tableNumber}` });
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' }); }
    finally { setRemovingAll(false); }
  };

  // Cash Game: Close table (set inactive via assignment API, no players left)
  const [closingTable, setClosingTable] = useState(false);

  // ── Toast notification state ──
  const [toast, setToast] = useState(null);

  // ── Toast auto-dismiss ──
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);
  const [endGameReview, setEndGameReview] = useState(null);
  const cashGameId = table?.game?.id || table?.current_game_id;
  const endCashGame = async () => {
    if (closingTable || !endGameReview || isPreview) return;
    const { venue, ...intent } = endGameReview;
    if (tournamentMode || seatedPlayers.length || table?.id !== intent.table_id || cashGameId !== intent.game_id || String(effectiveVenueId) !== String(venue)) {
      setEndGameReview(null);
      setToast({ type: 'error', text: 'The Game Changed. Review The Table Again.' });
      return;
    }
    setClosingTable(true);
    try {
      const action = 'tablet-end-cash-game';
      const res = await createDealerFetch(venue)('/api/commander/dealer/end-game', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...intent, request_id: floorOperationKey(venue, action, intent) }),
      });
      const json = await readJson(res);
      const result = apiData(json);
      if (!res.ok || json?.success !== true || result.closed !== true || result.game_id !== intent.game_id || result.table_id !== intent.table_id) {
        setToast({ type: 'error', text: apiMessage(json, 'Could Not Confirm Game Closure. Refresh And Retry.') });
        return;
      }
      finishFloorOperation(venue, action);
      setEndGameReview(null);
      broadcastChange('tables');
      broadcastChange('games');
      broadcastChange('waitlist');
      clearKioskPinHandoff();
      router.push('/commander/poker-room');
    } catch {
      setToast({ type: 'error', text: 'Could Not Confirm Game Closure. Check Your Connection And Retry.' });
    } finally { setClosingTable(false); }
  };
  const closeTableAction = async () => {
    if (isPreview) return;
    if (tournamentMode && seatedPlayers.length > 0) {
      setToast({
        type: 'error',
        text: `Table ${tableNumber} Still Has ${seatedPlayers.length} Tournament Player${seatedPlayers.length === 1 ? '' : 's'}. Break This Table From The Tournament Director Console.`
      });
      return;
    }
    setClosingTable(true);
    try {
      const res = await createDealerFetch()('/api/commander/table-assignments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table_id: table?.id })
      });
      const json = await readJson(res);
      if (res.ok && json?.success !== false) {
        clearKioskPinHandoff();
        router.push('/commander/poker-room');
      } else {
        if (maybePromptStaffPinOnAuthError(res, json, 'Close Table')) return;
        setToast({ type: 'error', text: apiMessage(json, 'Close Table Failed.') });
      }
    } catch (err) { console.warn(err); setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' }); }
    finally { setClosingTable(false); }
  };

  const resolveVenueId = () => {
    if (table?.venue_id) return table.venue_id;
    if (queryVenue) return queryVenue;
    if (venueId) return venueId;
    if (lastKnownVenueIdRef.current) return lastKnownVenueIdRef.current;
    try { return JSON.parse(getStaffSession() || '{}').venue_id || ''; } catch { return ''; }
  };

  const clearKioskPinHandoff = () => {
    if (typeof window === 'undefined') return;
    try {
      if (window.sessionStorage.getItem('commander_kiosk_pin_handoff') === '1') {
        window.localStorage.removeItem('commander_staff');
        window.sessionStorage.removeItem('commander_kiosk_pin_handoff');
      }
    } catch { /* ignore unavailable storage */ }
  };

  const handleExitDealer = () => {
    clearKioskPinHandoff();
    router.push('/commander/poker-room');
  };

  const verifyUnlockPin = async () => {
    const cleanPin = String(unlockPin || '').replace(/\D/g, '');
    if (cleanPin.length !== 4) {
      setUnlockPinError('Enter A 4-Digit Staff PIN');
      return;
    }
    const vid = resolveVenueId();
    if (!vid) {
      setUnlockPinError('Venue Not Loaded Yet');
      return;
    }
    const effectivePurpose = screenLocked ? 'unlock' : dealerPinPurpose;
    const epoch = credentialEpoch.current;
    setUnlockPinBusy(true);
    setUnlockPinError('');
    try {
      const headers = { 'Content-Type': 'application/json' };
      const staffSess = getStaffSession();
      if (staffSess) headers['x-staff-session'] = staffSess;
      const res = await fetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          venue_id: vid,
          pin_code: cleanPin,
          purpose: 'override',
        }),
      });
      if (res.status >= 500) {
        setUnlockPinError('Server Error Checking PIN. Try Again.');
        return;
      }
      const json = await readJson(res);
      if (!mountedRef.current || epoch !== credentialEpoch.current) return;
      const payload = apiData(json);
      const verifiedStaff = payload?.staff || payload?.session || null;
      if (res.ok && json?.success && verifiedStaff) {
        const pairVid = verifiedStaff.venue_id || vid;
        if (pairVid) lastKnownVenueIdRef.current = String(pairVid);
        const verifiedSession = {
          ...verifiedStaff,
          auth_type: verifiedStaff.auth_type || 'pin',
          pin_verified: true,
          ...(payload?.permissions ? { permissions: payload.permissions } : {}),
        };
        if (effectivePurpose === 'pair') {
          const paired = await pairDevice({
            venueId: pairVid,
            tableNumber: Number(tableNumber),
            staffSession: verifiedStaff,
          });
          if (!mountedRef.current || epoch !== credentialEpoch.current) return;
          setPinModalOpen(false);
          setUnlockPin('');
          setUnlockPinError('');
          if (paired) {
            resetRevokedState();
            setToast({ type: 'success', text: 'Tablet Paired With This Table' });
            fetchTableRef.current?.();
            fetchTabletSyncRef.current?.();
          } else {
            setToast({ type: 'error', text: 'Could Not Pair This Tablet - Try Again' });
          }
          return;
        }
        if (effectivePurpose === 'audit') {
          // Keep audit PIN session strictly in ephemeral React state (never localStorage)
          setPinModalOpen(false);
          setUnlockPin('');
          setUnlockPinError('');
          setAuditStaffSession(verifiedSession);
          setAuditDrawerOpen(true);
          return;
        }
        if (!getDeviceCredential(pairVid, tableNumber) && pairVid && tableNumber) {
          const paired = await pairDevice({
            venueId: pairVid,
            tableNumber: Number(tableNumber),
            staffSession: verifiedStaff,
          });
          if (!mountedRef.current || epoch !== credentialEpoch.current) return;
          if (paired) resetRevokedState();
        }
        if (typeof window !== 'undefined') {
          try {
            if (window.sessionStorage.getItem('commander_kiosk_pin_handoff') === '1' || !window.localStorage.getItem('commander_staff')) {
              window.localStorage.setItem('commander_staff', JSON.stringify(verifiedSession));
              window.sessionStorage.setItem('commander_kiosk_pin_handoff', '1');
            }
          } catch { /* ignore unavailable storage */ }
        }
        const wasStaffAction = effectivePurpose === 'staff_action';
        const actionLabel = dealerPinActionLabel;
        setScreenLocked(false);
        setPinModalOpen(false);
        setDealerPinPurpose('unlock');
        setDealerPinActionLabel('');
        setUnlockPin('');
        setUnlockPinError('');
        if (wasStaffAction) {
          setToast({ type: 'success', text: `Staff PIN Verified - Retry ${actionLabel || 'Action'}` });
        }
      } else {
        setUnlockPin('');
        setUnlockPinError(apiMessage(json, 'Invalid Staff PIN'));
      }
    } catch {
      setUnlockPinError('Network Error - Try Again');
    } finally {
      setUnlockPinBusy(false);
    }
  };

  // The pad listens on the window and holds the focus: it used to hear only keys
  // pressed while one of its own buttons had focus.
  const pinPadOpen = screenLocked || pinModalOpen;
  const pinSheetRef = useDialogFocus({ open: pinPadOpen, disableEscape: true, focusSheet: true });
  usePinPadKeys({
    active: pinPadOpen,
    busy: unlockPinBusy,
    digits: unlockPin,
    onDigits: (next) => { setUnlockPin(next); setUnlockPinError(''); },
    onSubmit: () => verifyUnlockPin(),
  });

  const requestFloor = () => sendQuickFloorCall('floor_assistance');

  const sendQuickFloorCall = async (reason) => {
    if (isPreview || requestLocks.current.has(reason)) return;
    requestLocks.current.add(reason);
    const label = DEALER_REQUESTS[reason];
    if (reason !== 'floor_assistance') setQuickCallBusy(reason);
    else setSendingFloorScope(requestScope);
    try {
      const vid = resolveVenueId();
      const operation = `dealer-request-${tableNumber}-${reason}`;
      const intent = { venue_id: vid, table_number: Number(tableNumber), dealer_request: reason };
      const wr = await resilientWrite('/api/commander/floor-call', {
        method: 'POST',
        headers: { 'X-Idempotency-Key': floorOperationKey(vid, operation, intent) },
        body: intent,
      }, {
        actionType: 'floor_call',
        label: `${label} - Table ${tableNumber}`,
        fetchImpl: createDealerFetch(vid),
        allowOfflineQueue: Boolean(getStaffSession()),
      });
      const receipt = apiData(wr.data);
      if (wr.queuedOffline) {
        setToast({ type: 'success', text: `Offline - ${label} Queued For Auto-Sync` });
      } else if (wr.ok && wr.data?.success && receipt?.id && receipt.reason === reason) {
        finishFloorOperation(vid, operation);
        ++syncSequence.current;
        setRequestBoard(prev => {
          const remaining = prev?.scope === requestScope ? prev.calls.filter(c => c.reason !== reason) : [];
          return { scope: requestScope, calls: OPEN_REQUESTS[receipt.status] ? [receipt, ...remaining] : remaining };
        });
        broadcastChange('floor_calls');
        setToast({ type: 'success', text: `${label} · ${OPEN_REQUESTS[receipt.status] || receipt.status}` });
      } else {
        setToast({ type: 'error', text: wr.error || `${label} Request Failed` });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error - Try Again' });
    } finally {
      requestLocks.current.delete(reason);
      if (reason !== 'floor_assistance') setQuickCallBusy('');
      else setSendingFloorScope(null);
    }
  };

  const sendFoodDrinkRequest = async () => {
    if (isPreview) return;
    setQuickCallBusy('food');
    try {
      const vid = resolveVenueId();
      const res = await createDealerFetch(vid)('/api/commander/services/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: vid,
          table_number: parseInt(tableNumber, 10),
          request_type: 'food',
          details: { notes: `Dealer Requested Food / Drink Service At Table ${tableNumber}` }
        })
      });
      const json = await readJson(res);
      if (res.ok && json?.success !== false) {
        setToast({ type: 'success', text: `Food / Drink Runner Called To Table ${tableNumber}` });
      } else {
        setToast({ type: 'error', text: apiMessage(json, 'Service Request Failed') });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error - Try Again' });
    } finally {
      setQuickCallBusy('');
    }
  };

  const submitHighHandAlert = async () => {
    if (isPreview || !hhPlayerName.trim() || !hhDescription.trim()) return;
    setHhSubmitting(true);
    try {
      const vid = resolveVenueId();
      const res = await createDealerFetch(vid)('/api/commander/high-hands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: vid,
          player_name: hhPlayerName.trim(),
          hand_description: hhDescription.trim(),
          table_number: parseInt(tableNumber, 10),
          auto_verify: false
        })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: apiMessage(json, 'High Hand Alert Failed') });
        return;
      }
      broadcastChange('high_hands');
      setHighHandModal(false);
      setHhPlayerName('');
      setHhDescription('');
      setToast({ type: 'success', text: `High Hand Alert Sent For Table ${tableNumber}!` });
    } catch {
      setToast({ type: 'error', text: 'Network Error - Try Again' });
    } finally {
      setHhSubmitting(false);
    }
  };

  const handleDealerRotationAction = async (action) => {
    if (isPreview) return;
    const vid = resolveVenueId();
    const targetDealerId = currentDealer?.id || (action === 'return' ? breakDealerIdRef.current : null);
    if (!targetDealerId) {
      setToast({ type: 'error', text: 'Scan A Dealer Into This Table First.' });
      return;
    }
    setQuickCallBusy(`dealer_${action}`);
    try {
      const res = await createDealerFetch(vid)('/api/commander/dealers/rotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: vid,
          dealer_id: targetDealerId,
          action
        })
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setToast({ type: 'error', text: apiMessage(json, 'Dealer Rotation Update Failed') });
        return;
      }
      if (action === 'break') {
        breakDealerIdRef.current = targetDealerId;
        setBreakTimer(Date.now());
        setCurrentDealer(null);
      } else if (action === 'return') {
        breakDealerIdRef.current = null;
        setBreakTimer(null);
        setBreakSeconds(0);
      } else if (action === 'push') {
        breakDealerIdRef.current = null;
        setCurrentDealer(null);
      }
      setDealerPushMenu(false);
      broadcastChange('dealers');
      setToast({ type: 'success', text: apiData(json).message || 'Dealer Rotation Updated' });
      await fetchTable();
    } catch {
      setToast({ type: 'error', text: 'Network Error - Try Again' });
    } finally {
      setQuickCallBusy('');
    }
  };

  const startSeatTimer = (seatNum, preset, playerName) => {
    if (isPreview) return;
    const key = String(seatNum);
    const nowMs = Date.now();
    const entry = {
      kind: preset.kind,
      label: preset.label,
      shortLabel: preset.shortLabel,
      durationSec: preset.durationSec,
      startedAt: nowMs,
      expiresAt: nowMs + preset.durationSec * 1000,
      playerName: playerName || `Seat ${seatNum}`,
    };
    setSeatTimers((prev) => {
      const next = { ...prev, [key]: entry };
      if (typeof window !== 'undefined' && seatTimerStorageKey) {
        try {
          window.localStorage.setItem(seatTimerStorageKey, JSON.stringify(next));
        } catch { /* ignore */ }
      }
      return next;
    });
    setTimerNowMs(nowMs);
    broadcastChange('tables');
    setToast({ type: 'success', text: `Seat ${seatNum} ${preset.label} Started` });
  };

  const clearSeatTimer = (seatNum) => {
    if (isPreview) return;
    const key = String(seatNum);
    setSeatTimers((prev) => {
      const next = { ...prev };
      delete next[key];
      if (typeof window !== 'undefined' && seatTimerStorageKey) {
        try {
          window.localStorage.setItem(seatTimerStorageKey, JSON.stringify(next));
        } catch { /* ignore */ }
      }
      return next;
    });
    broadcastChange('tables');
    setToast({ type: 'success', text: `Seat ${seatNum} Timer Cleared` });
  };

  const callFloorToPickUp = async (seatNum, timerInfo) => {
    if (isPreview) return;
    setPickupCallSeat(seatNum);
    try {
      const vid = resolveVenueId();
      const res = await createDealerFetch(vid)('/api/commander/floor-calls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: vid,
          table_number: parseInt(tableNumber, 10),
          reason: 'player_issue',
          priority: 'urgent',
          description: `Seat ${seatNum} (${timerInfo?.playerName || 'Player'}) ${timerInfo?.label || 'Away / TMW'} Expired 0:00 - Call Floor To Pick Up Chips`,
          called_by: 'dealer',
        }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success && apiData(json).id) {
        broadcastChange('floor_calls');
        broadcastChange('tables');
        setToast({ type: 'success', text: `Floor Called To Pick Up Seat ${seatNum}` });
      } else {
        setToast({ type: 'error', text: apiMessage(json, 'Floor Pick Up Call Failed') });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error - Try Again' });
    } finally {
      setPickupCallSeat(null);
    }
  };

  const toggleHouseRule = async (ruleKey, ruleLabel) => {
    if (isPreview || houseRuleSaving) return;
    const prevRules = { ...houseRules };
    const nextValue = !houseRules[ruleKey];
    const nextRules = { ...houseRules, [ruleKey]: nextValue };
    setHouseRules(nextRules);
    setHouseRuleSaving(ruleKey);
    try {
      const vid = resolveVenueId();
      const res = await createDealerFetch(vid)('/api/commander/tables/house-rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue_id: vid,
          table_id: table?.id || undefined,
          table_number: parseInt(tableNumber, 10),
          house_rules: nextRules,
          rules: nextRules,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || json?.success === false) {
        setHouseRules(prevRules);
        setToast({ type: 'error', text: apiError(json, `Failed To Update ${ruleLabel}`) });
        return;
      }
      if (typeof window !== 'undefined' && houseRulesStorageKey) {
        try {
          window.localStorage.setItem(houseRulesStorageKey, JSON.stringify(nextRules));
        } catch { /* ignore */ }
      }
      broadcastChange('tables');
      setToast({ type: 'success', text: `${ruleLabel} ${nextValue ? 'Enabled' : 'Disabled'}` });
    } catch {
      setHouseRules(prevRules);
      setToast({ type: 'error', text: `Connection Error - Failed To Update ${ruleLabel}` });
    } finally {
      setHouseRuleSaving('');
    }
  };

  const dealerShotClockCfg = normalizeShotClockConfig(tournamentMode || {});
  const dealerTournamentSettings = tournamentMode?.settings && typeof tournamentMode.settings === 'object'
    ? tournamentMode.settings
    : {};
  const dealerFleetShotClockActive = Boolean(
    dealerTournamentSettings.fleet_shot_clock_active
    || dealerTournamentSettings.shot_clock?.fleet_shot_clock_active
  );
  const dealerGlobalTimeBankBonus = extractGlobalTimeBankBonus(dealerTournamentSettings);
  const effectiveDealerShotClockEnabled = Boolean(dealerShotClockCfg.enabled);
  const effectiveDealerTimeBankChips = dealerShotClockCfg.time_bank_chips + dealerGlobalTimeBankBonus;

  useEffect(() => {
    setDealerSeatTimeBanks({});
    setDealerActiveTimeBankSeat(null);
    prevGlobalGrantRef.current = { tid: tournamentMode?.tournament_id || null, bonus: dealerGlobalTimeBankBonus };
    prevFleetShotClockRef.current = { tid: tournamentMode?.tournament_id || null, active: dealerFleetShotClockActive };
    if (!effectiveDealerShotClockEnabled) { dealerClock.clear(); setDealerShotClockCollapsed(false); }
  }, [tournamentMode?.tournament_id, effectiveDealerShotClockEnabled, dealerShotClockCfg.time_bank_chips, dealerClock.clear]);

  // Apply live global TD +N time-bank refills to already-tracked seats without resetting spent chips
  useEffect(() => {
    const tid = tournamentMode?.tournament_id || null;
    if (!tid) return;
    const prev = prevGlobalGrantRef.current;
    if (prev.tid === tid && dealerGlobalTimeBankBonus > prev.bonus) {
      const delta = dealerGlobalTimeBankBonus - prev.bonus;
      setDealerSeatTimeBanks((curr) => {
        const next = {};
        for (const [k, v] of Object.entries(curr)) {
          next[k] = Number(v || 0) + delta;
        }
        return next;
      });
      setToast({
        type: 'success',
        text: `TD Granted +${delta} Global Time Bank Chip${delta === 1 ? '' : 's'} To All Seats`,
      });
    }
    prevGlobalGrantRef.current = { tid, bonus: dealerGlobalTimeBankBonus };
  }, [tournamentMode?.tournament_id, dealerGlobalTimeBankBonus]);

  // Hydrate break-end readiness check-in state from tournament settings / clock state
  useEffect(() => {
    const tNumKey = String(parseInt(tableNumber, 10) || tableNumber || '');
    if (!tNumKey || !tournamentMode?.tournament_id) return;
    const saved = dealerTournamentSettings.break_readiness?.[tNumKey]
      || tournamentMode.clock?.clock_state?.break_readiness?.[tNumKey]
      || null;
    if (saved && typeof saved === 'object') {
      setBreakReadiness({
        dealer_seated: Boolean(saved.dealer_seated),
        color_up_verified: Boolean(saved.color_up_verified),
        bags_unbagged: Boolean(saved.bags_unbagged),
      });
    }
  }, [tableNumber, tournamentMode?.tournament_id, dealerTournamentSettings.break_readiness, tournamentMode?.clock?.clock_state?.break_readiness]);

  const toggleDealerBreakReadiness = useCallback(async (field) => {
    const tid = tournamentMode?.tournament_id;
    const parsedTableNum = parseInt(tableNumber, 10);
    if (isPreview || !tid || !Number.isInteger(parsedTableNum) || parsedTableNum <= 0 || breakReadinessBusy) return;
    const prev = breakReadiness;
    const next = { ...prev, [field]: !prev[field] };
    const allReady = Boolean(next.dealer_seated && next.color_up_verified && next.bags_unbagged);
    setBreakReadiness(next);
    setBreakReadinessBusy(true);
    try {
      const res = await createDealerFetch()(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'table_break_ready',
          table_number: parsedTableNum,
          dealer_seated: next.dealer_seated,
          color_up_verified: next.color_up_verified,
          bags_unbagged: next.bags_unbagged,
          ready: allReady,
        }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) {
        setBreakReadiness(prev);
        setToast({ type: 'error', text: apiMessage(json, 'Failed To Sync Break-End Readiness.') });
        return;
      }
      broadcastChange('tournaments');
      if (allReady) {
        setToast({ type: 'success', text: `Table ${parsedTableNum} Break-End Readiness Confirmed` });
      }
    } catch {
      setBreakReadiness(prev);
      setToast({ type: 'error', text: 'Network Error Syncing Break-End Readiness.' });
    } finally {
      setBreakReadinessBusy(false);
    }
  }, [tournamentMode?.tournament_id, tableNumber, isPreview, breakReadinessBusy, breakReadiness, createDealerFetch]);

  const dealerWave5Telemetry = tournamentMode?.wave5_telemetry
    || tournamentMode?.clock?.wave5_telemetry
    || tournamentMode?.settings?.wave5_telemetry
    || {};

  const dealerWave5MixedCfg = dealerWave5Telemetry.mixed_game_rotation
    || tournamentMode?.settings?.wave5_mixed_game
    || tournamentMode?.settings?.mixed_game
    || tournamentMode?.settings?.wave5?.mixed_game
    || {};

  const dealerWave5TagRoster = useMemo(
    () => resolveDealerTagTeamRoster(dealerWave5Telemetry, tournamentMode?.settings, tableNumber),
    [dealerWave5Telemetry, tournamentMode?.settings, tableNumber]
  );

  const dealerActiveWave5Penalties = useMemo(() => {
    const telPens = normalizeDealerWave5Penalties(dealerWave5Telemetry.active_penalties);
    const setPens = normalizeDealerWave5Penalties(tournamentMode?.settings?.wave5_penalties);
    return telPens.length > 0 ? telPens : setPens;
  }, [dealerWave5Telemetry.active_penalties, tournamentMode?.settings?.wave5_penalties]);

  useEffect(() => {
    const mgHand = Number(
      dealerWave5Telemetry.mixed_game_rotation?.current_hand_number
      ?? tournamentMode?.settings?.wave5_mixed_game?.current_hand_number
      ?? tournamentMode?.settings?.mixed_game?.current_hand_number
      ?? tournamentMode?.settings?.wave5?.mixed_game?.current_hand_number
    );
    if (Number.isFinite(mgHand) && mgHand >= 1) {
      setWave5MixedHandNum(mgHand);
    }
    if (dealerWave5TagRoster) {
      const rosterMembers = asArray(dealerWave5TagRoster.members);
      if (dealerWave5TagRoster.active_member_id && rosterMembers.length > 0) {
        const idx = rosterMembers.findIndex((m) => String(m?.id) === String(dealerWave5TagRoster.active_member_id));
        if (idx >= 0) setWave5TagTeamIdx(idx);
      }
      if (Array.isArray(dealerWave5TagRoster.swap_history)) {
        setWave5TagTeamSwaps(dealerWave5TagRoster.swap_history);
      }
    }
  }, [
    dealerWave5Telemetry.mixed_game_rotation?.current_hand_number,
    tournamentMode?.settings?.wave5_mixed_game?.current_hand_number,
    tournamentMode?.settings?.mixed_game?.current_hand_number,
    tournamentMode?.settings?.wave5?.mixed_game?.current_hand_number,
    dealerWave5TagRoster,
  ]);

  const dealerWave5MixedState = computeMixedGameRotationState({
    rotationKey: dealerWave5MixedCfg.rotation_key || dealerWave5MixedCfg.rotationKey || tournamentMode?.settings?.game_variant || 'horse',
    customGames: Array.isArray(dealerWave5MixedCfg.custom_games || dealerWave5MixedCfg.games)
      ? (dealerWave5MixedCfg.custom_games || dealerWave5MixedCfg.games)
      : null,
    mode: dealerWave5MixedCfg.mode || 'hands',
    handsPerGame: Number(dealerWave5MixedCfg.hands_per_game ?? dealerWave5MixedCfg.handsPerGame ?? 8) || 8,
    minutesPerGame: Number(dealerWave5MixedCfg.minutes_per_game ?? dealerWave5MixedCfg.minutesPerGame ?? 30) || 30,
    currentHandNumber: wave5MixedHandNum,
    elapsedMinutes: Number(dealerWave5MixedCfg.elapsed_minutes ?? dealerWave5MixedCfg.elapsedMinutes ?? 0) || 0,
    dealerSelectedGame: dealerWave5MixedCfg.dealer_selected_game || dealerWave5MixedCfg.dealerSelectedGame || '',
  });

  const dealerWave5TagMembers = (() => {
    const rosterMembers = asArray(dealerWave5TagRoster?.members);
    if (rosterMembers.length >= 2) return rosterMembers;
    const cfgMembers = asArray(
      tournamentMode?.settings?.wave5_tag_team?.members
      || tournamentMode?.settings?.tag_team?.members
      || tournamentMode?.settings?.wave5?.tag_team?.members
    );
    if (cfgMembers.length >= 2) return cfgMembers;
    return [
      { id: 'partner-a', name: 'Partner A' },
      { id: 'partner-b', name: 'Partner B' },
    ];
  })();
  const dealerWave5TagState = evaluateTagTeamRosterState({
    teamId: dealerWave5TagRoster?.team_id || `table-${tableNumber || 1}`,
    members: dealerWave5TagMembers,
    activeMemberId: dealerWave5TagMembers[wave5TagTeamIdx % dealerWave5TagMembers.length]?.id,
    swapHistory: wave5TagTeamSwaps,
    mandatoryMinSwaps: 1,
  });

  const handleDealerWave5FloorDispatch = useCallback(async (category, label) => {
    const tid = tournamentMode?.tournament_id;
    const parsedTableNum = parseInt(tableNumber, 10);
    if (isPreview || !tid || !Number.isInteger(parsedTableNum) || parsedTableNum <= 0 || wave5ActionBusy) return;
    const ticket = buildFloorDispatchTicket({
      tableNumber: parsedTableNum,
      category,
      requestedBy: currentDealer?.name || `Table ${parsedTableNum} Dealer`,
    });
    setWave5ActionBusy(category);
    try {
      const scopedFetch = createDealerFetch();
      const res = await scopedFetch(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'floor_dispatch_ticket',
          table_number: parsedTableNum,
          category: ticket.category,
          ticket,
        }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success !== false) {
        const respData = json ? apiData(json) : {};
        const serverTicketId = respData?.ticket?.id || json?.ticket?.id || respData?.id || ticket.id;
        broadcastChange('tournaments');
        setToast({ type: 'success', text: `${label} Dispatched For Table ${parsedTableNum} (${serverTicketId})` });
      } else {
        setToast({ type: 'error', text: apiMessage(json, `${label} Dispatch Failed.`) });
      }
    } catch {
      setToast({ type: 'error', text: `Network Error Dispatching ${label}.` });
    } finally {
      setWave5ActionBusy('');
    }
  }, [tournamentMode?.tournament_id, tableNumber, isPreview, wave5ActionBusy, currentDealer?.name, createDealerFetch]);

  const handleDealerWave5AdvanceMixedGame = useCallback(async () => {
    const tid = tournamentMode?.tournament_id;
    const parsedTableNum = parseInt(tableNumber, 10);
    if (isPreview || !tid || !Number.isInteger(parsedTableNum) || parsedTableNum <= 0 || wave5ActionBusy) return;
    const step = Number(dealerWave5MixedState.units_per_game || 8);
    const nextHand = wave5MixedHandNum + step;
    setWave5ActionBusy('advance_mixed_game');
    try {
      const scopedFetch = createDealerFetch();
      const res = await scopedFetch(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'advance_mixed_game',
          table_number: parsedTableNum,
          current_hand_number: nextHand,
          next_game: dealerWave5MixedState.next_game,
        }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success !== false) {
        const respData = json ? apiData(json) : {};
        const serverHand = Number(
          respData?.mixed_game_rotation?.current_hand_number
          ?? respData?.wave5_telemetry?.mixed_game_rotation?.current_hand_number
          ?? nextHand
        );
        setWave5MixedHandNum(Number.isFinite(serverHand) && serverHand >= 1 ? serverHand : nextHand);
        broadcastChange('tournaments');
        setToast({ type: 'success', text: `Mixed Game Advanced To ${dealerWave5MixedState.next_game}` });
      } else {
        setToast({ type: 'error', text: apiMessage(json, 'Advance Mixed Game Failed.') });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Advancing Mixed Game.' });
    } finally {
      setWave5ActionBusy('');
    }
  }, [tournamentMode?.tournament_id, tableNumber, isPreview, wave5ActionBusy, dealerWave5MixedState.units_per_game, dealerWave5MixedState.next_game, wave5MixedHandNum, createDealerFetch]);

  const handleDealerWave5SubmitBreakChips = useCallback(async () => {
    const tid = tournamentMode?.tournament_id;
    const parsedTableNum = parseInt(tableNumber, 10);
    if (isPreview || !tid || !Number.isInteger(parsedTableNum) || parsedTableNum <= 0 || wave5ActionBusy) return;
    const submissions = seatedPlayers
      .filter((p) => p && p.status !== 'eliminated')
      .map((p) => ({
        player_id: p.player_id || p.entry_id || p.id || null,
        player_name: String(p.player_name || `Seat ${p.seat_number || 0}`).trim(),
        table_number: parsedTableNum,
        seat_number: Math.max(0, Number(p.seat_number) || 0),
        chip_count: Math.max(0, Math.round(Number(p.current_chips ?? p.chips ?? 0) || 0)),
        dealer_verified: true,
      }));
    const reconciled = reconcileBreakChipCounts(submissions, {
      totalChipsInPlay: Number(tournamentMode?.total_chips_in_play || 0),
    });
    setWave5ActionBusy('submit_break_chips');
    try {
      const scopedFetch = createDealerFetch();
      const res = await scopedFetch(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit_break_chips',
          table_number: parsedTableNum,
          dealer_verified: true,
          submissions,
          summary: reconciled,
        }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success !== false) {
        broadcastChange('tournaments');
        setToast({ type: 'success', text: `Dealer-Verified Break Chips Submitted (${reconciled.verified_count} Seats)` });
      } else {
        setToast({ type: 'error', text: apiMessage(json, 'Break Chip Count Submit Failed.') });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Submitting Break Chip Counts.' });
    } finally {
      setWave5ActionBusy('');
    }
  }, [tournamentMode?.tournament_id, tournamentMode?.total_chips_in_play, tableNumber, isPreview, wave5ActionBusy, seatedPlayers, createDealerFetch]);

  const handleDealerWave5TagTeamSwap = useCallback(async () => {
    const tid = tournamentMode?.tournament_id;
    const parsedTableNum = parseInt(tableNumber, 10);
    if (isPreview || !tid || !Number.isInteger(parsedTableNum) || parsedTableNum <= 0 || wave5ActionBusy) return;
    const currentPartner = dealerWave5TagMembers[wave5TagTeamIdx % dealerWave5TagMembers.length];
    const nextIdx = (wave5TagTeamIdx + 1) % dealerWave5TagMembers.length;
    const nextPartner = dealerWave5TagMembers[nextIdx];
    const nextSwaps = [
      ...wave5TagTeamSwaps,
      {
        from_member_id: currentPartner?.id || null,
        to_member_id: nextPartner?.id || null,
        at: new Date().toISOString(),
      },
    ];
    const teamId = dealerWave5TagRoster?.team_id || `table-${parsedTableNum}`;
    const firstActiveSeat = seatedPlayers.find((p) => p && p.status !== 'eliminated');
    const seatNum = Number(dealerWave5TagRoster?.seat_number ?? firstActiveSeat?.seat_number ?? 1) || 1;
    setWave5ActionBusy('tag_team_swap');
    try {
      const scopedFetch = createDealerFetch();
      const res = await scopedFetch(`/api/commander/tournaments/${encodeURIComponent(tid)}/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'tag_team_swap',
          table_number: parsedTableNum,
          seat_number: seatNum,
          team_id: teamId,
          members: dealerWave5TagMembers,
          active_member_id: nextPartner?.id,
          swap_history: nextSwaps,
        }),
      });
      const json = await readJson(res);
      if (res.ok && json?.success !== false) {
        const respData = json ? apiData(json) : {};
        const serverRoster = respData?.roster || respData?.tag_team_roster || null;
        if (serverRoster?.active_member_id) {
          const foundIdx = dealerWave5TagMembers.findIndex((m) => String(m?.id) === String(serverRoster.active_member_id));
          setWave5TagTeamIdx(foundIdx >= 0 ? foundIdx : nextIdx);
        } else {
          setWave5TagTeamIdx(nextIdx);
        }
        setWave5TagTeamSwaps(Array.isArray(serverRoster?.swap_history) ? serverRoster.swap_history : nextSwaps);
        broadcastChange('tournaments');
        setToast({ type: 'success', text: `Tag-Team Active Player Swapped To ${nextPartner?.name || 'Partner'}` });
      } else {
        setToast({ type: 'error', text: apiMessage(json, 'Tag-Team Swap Failed.') });
      }
    } catch {
      setToast({ type: 'error', text: 'Network Error Recording Tag-Team Swap.' });
    } finally {
      setWave5ActionBusy('');
    }
  }, [tournamentMode?.tournament_id, tableNumber, isPreview, wave5ActionBusy, wave5TagTeamIdx, dealerWave5TagMembers, wave5TagTeamSwaps, dealerWave5TagRoster, seatedPlayers, createDealerFetch]);

  const startDealerShotClock = useCallback((initialSecondsOverride = null) => {
    if (!effectiveDealerShotClockEnabled) return;
    const baseDur = dealerShotClockCfg.seconds || 30;
    const startVal = Number.isFinite(initialSecondsOverride) && initialSecondsOverride > 0 ? initialSecondsOverride : baseDur;
    dealerClock.start(startVal);
    setDealerShotClockCollapsed(false);
  }, [dealerShotClockCfg.seconds, effectiveDealerShotClockEnabled, dealerClock.start]);

  // Sync live global TD fleet shot clock activation
  useEffect(() => {
    const tid = tournamentMode?.tournament_id || null;
    if (!tid) return;
    const prev = prevFleetShotClockRef.current;
    if (effectiveDealerShotClockEnabled && prev.tid === tid && !prev.active && dealerFleetShotClockActive) {
      setToast({ type: 'success', text: 'TD Activated Fleet Shot Clock For All Tables' });
    }
    prevFleetShotClockRef.current = { tid, active: dealerFleetShotClockActive };
  }, [tournamentMode?.tournament_id, dealerFleetShotClockActive, dealerShotClockSec, startDealerShotClock, effectiveDealerShotClockEnabled]);

  const stopDealerShotClock = useCallback(() => {
    dealerClock.clear();
    setDealerShotClockCollapsed(false);
  }, [dealerClock.clear]);

  const getDealerSeatTimeBanksLeft = useCallback((seatNum) => {
    const key = String(seatNum);
    if (Object.prototype.hasOwnProperty.call(dealerSeatTimeBanks, key)) {
      return dealerSeatTimeBanks[key];
    }
    return effectiveDealerTimeBankChips;
  }, [dealerSeatTimeBanks, effectiveDealerTimeBankChips]);

  const spendDealerSeatTimeBank = useCallback((seatNum, playerName = '') => {
    const key = String(seatNum);
    const current = Object.prototype.hasOwnProperty.call(dealerSeatTimeBanks, key)
      ? dealerSeatTimeBanks[key]
      : effectiveDealerTimeBankChips;
    if (current <= 0) return;
    const addSecs = dealerShotClockCfg.time_bank_seconds || 30;
    setDealerSeatTimeBanks((prev) => ({ ...prev, [key]: Math.max(0, current - 1) }));
    setDealerActiveTimeBankSeat(seatNum);
    if (dealerShotClockSec === null) {
      startDealerShotClock((dealerShotClockCfg.seconds || 30) + addSecs);
    } else {
      dealerClock.extend(addSecs);
    }
    setToast({
      type: 'success',
      text: `${playerName || `Seat ${seatNum}`} Used +${addSecs}s Time Bank (${current - 1} Left)`,
    });
  }, [dealerSeatTimeBanks, effectiveDealerTimeBankChips, dealerShotClockCfg, dealerShotClockSec, startDealerShotClock, dealerClock.extend]);

  useEffect(() => {
    if (!loading && addTimePlayer && !seatedPlayers.some((player) => sameCashSitting(player, addTimePlayer))) {
      setAddTimePlayer(null);
      setToast({ type: 'error', text: 'This Seat Changed. Select The Current Player To Continue.' });
    }
  }, [loading, seatedPlayers, addTimePlayer]);

  useEffect(() => {
    if (loading || !router.isReady || !getStaffSession()) return;
    const q = router.query;
    const seat = Number(q.player_seat);
    if (!Number.isInteger(seat) || seat < 1) return;
    const signature = JSON.stringify([tableNumber, q.player_seat, q.player_session, q.player_occupancy, q.player_entry, q.player_member]);
    if (playerHandoffHandled.current === signature) return;
    const expected = [['player_session', 'session_id'], ['player_occupancy', 'occupancy_id'], ['player_entry', 'entry_id'], ['player_member', 'member_id']]
      .filter(([key]) => typeof q[key] === 'string' && q[key]);
    const player = seatedPlayers.find((candidate) => Number(candidate.seat_number) === seat);
    playerHandoffHandled.current = signature;
    if (player && expected.length && expected.every(([key, field]) => String(player[field] || (field === 'entry_id' ? player.id : '') || '') === q[key])) {
      if (tournamentMode) setTournamentActionPlayer(player); else setAddTimePlayer(player);
    } else {
      setToast({ type: 'success', text: `Select The Current Player At Seat ${seat}` });
    }
  }, [loading, router.isReady, router.query, tableNumber, seatedPlayers, tournamentMode]);

  if (loading) return <div className="min-h-screen bg-[#040D18] flex items-center justify-center"><Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" /></div>;

  const parsedCurrentTableNum = parseInt(tableNumber, 10);
  const isNextToBreakTable = (() => {
    if (!tournamentMode || !Number.isFinite(parsedCurrentTableNum)) return false;
    if (Number(tournamentMode.next_to_break_table) === parsedCurrentTableNum) return true;
    if (Number(tabletOps?.next_to_break_table) === parsedCurrentTableNum) return true;
    const bOrder = asArray(tournamentMode.breaking_order);
    if (bOrder.length > 0) {
      const first = bOrder[0];
      const firstNum = typeof first === 'object' ? Number(first?.table_number ?? first?.number) : Number(first);
      if (firstNum === parsedCurrentTableNum) return true;
    }
    const tList = asArray(tournamentMode.tables);
    if (tList.length > 1) {
      const order = computeTableBreakingOrder(tList);
      if (order[0]?.table_number === parsedCurrentTableNum) return true;
    }
    return false;
  })();
  const tournamentCurrency = tournamentMode?.currency || tournamentMode?.settings?.currency || 'USD';
  const isPkoOrBountyTournament = Boolean(
    tournamentMode && (
      Number(tournamentMode.bounty_amount || 0) > 0
      || ['bounty', 'pko', 'progressive_knockout'].includes(String(tournamentMode.tournament_type || '').toLowerCase())
    )
  );
  const resolveSeatBountyValue = (player) => {
    if (!tournamentMode || !player || isMysteryBounty(tournamentMode)) return 0;
    const explicit = Number(player.bounty_value || 0);
    if (explicit > 0) return explicit;
    return isPkoOrBountyTournament ? Number(tournamentMode.bounty_amount || 0) : 0;
  };

  const maxSeats = table?.max_seats || 9;
  const { dealerPos, seatPositions } = computeSeatPositions(maxSeats);
  const visibleDirectives = activeDirectives.filter((d) => d && d.id && !ackedDirectiveIds[d.id]);
  const unverifiedCount = tournamentMode
    ? displayPlayers.filter((p) => isTournamentSeatPending(p)).length
    : 0;
  const batchVerifiableCount = tournamentMode
    ? displayPlayers.filter((p) => isTournamentSeatPending(p) || p.absent_marked === true || p.incoming_move === true).length
    : 0;
  const visibleMoveOrders = outgoingMoveOrders.filter((o) => {
    const key = String(o?.id || `${o?.from_seat}-${o?.to_table}-${o?.to_seat}`);
    return o && !dismissedMoveIds[key];
  });
  const incomingHoldsBySeat = new Map(
    incomingHolds
      .filter((h) => h && Number(h.seat_number) > 0)
      .map((h) => [Number(h.seat_number), h])
  );
  const activeRunnerForPlayer = (player) => {
    if (!player) return null;
    const eid = String(player.entry_id || player.id || '');
    return runnerRequests.find((r) => {
      const st = String(r?.status || '').toLowerCase();
      if (st === 'completed' || st === 'cancelled' || st === 'resolved') return false;
      if (eid && r?.entry_id && String(r.entry_id) === eid) return true;
      return Number(r?.seat_number) > 0 && Number(r.seat_number) === Number(player.seat_number);
    }) || null;
  };
  const copy = getTabletCopy(tabletLang);
  const hasStaffSess = Boolean(typeof window !== 'undefined' && getStaffSession());
  const expiredSeatTimers = Object.entries(seatTimers)
    .map(([seatKey, info]) => {
      const remSec = timerNowMs && info?.expiresAt
        ? Math.max(0, Math.ceil((info.expiresAt - timerNowMs) / 1000))
        : (info?.durationSec ?? 0);
      return { seatNum: parseInt(seatKey, 10), info, remSec };
    })
    .filter((item) => Number.isFinite(item.seatNum) && timerNowMs !== null && item.remSec <= 0);

  return (
    <>
      {!isPreview && table && (
        <MysteryChestOverlay role="table" released={!table.tournament_id}
          tournamentId={isMysteryBounty(tournamentMode) ? tournamentMode.tournament_id : null}
          tableNumber={Number(tableNumber)} venueId={effectiveVenueId} request={createDealerFetch()} />
      )}
      <SEOHead
        title={`Dealer Tablet - Table ${tableNumber || ''} | Club Commander`}
        description="Club Commander Dealer Tablet Console For Live Cash And Tournament Table Management."
        noindex={true}
      />
      <InlineStyle css={`
        @keyframes pulse-warn { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }
        .time-warn { animation: pulse-warn 1.5s ease-in-out infinite; }
        @keyframes ping-flash { 0%, 100% { border-color: #1054AE; box-shadow: 0 0 0 0 rgba(16,84,174,0.35); } 50% { border-color: #1054AE; box-shadow: 0 0 42px 8px rgba(16,84,174,0.75); } }
      `} />
      <div className="tt-premium min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans flex flex-col relative" data-tablet-theme={tabletTheme(tabletOps?.table_theme)} onClickCapture={tabletControlFeedback} style={kioskRootStyle}>
        <TabletStatusStrip
          syncStatus={syncStatus}
          isOnline={isOnline}
          queuedCount={queuedActionsCount}
          lastSyncedAtMs={lastSyncedAtMs}
          nowMs={timerNowMs}
          highHandTicker={highHandTicker}
          isTournamentTable={Boolean(tournamentMode)}
          dealerHandoffBanner={dealerHandoffBanner}
          onDismissDealerHandoff={() => setDealerHandoffBanner(null)}
          lang={tabletLang}
          onChangeLang={(nextLang) => {
            langInitRef.current = true;
            setTabletLang(writeStoredTabletLang(nextLang));
          }}
          compact
        />
        {/* Header */}
        <div className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5 flex items-center justify-between gap-2 flex-shrink-0" data-page-bar="">
          <div className="min-w-0" role="status">
            <h1 className="sr-only">Table {tableNumber}</h1>
            <p className="text-xs text-[#BDD0E2] truncate">
              {clubName && clubName !== 'Poker Room' ? <><span className="text-[#F2F7FF] font-semibold">{clubName}</span>{' · '}</> : null}
              <span className="font-bold text-white">T{tableNumber}</span>{' · '}
              {tournamentMode
                ? <><span className="text-[#F2F7FF] font-semibold">{tabletTournamentTitle(tournamentDetails || tournamentMode, tournamentMode.name)}</span> - {seatedPlayers.length}/{maxSeats}</>
                : table?.mode === 'cash'
                  ? <>{String(table?.game_type || 'NLH').toUpperCase()} {table?.stakes || '$1/$2'} - {seatedPlayers.length}/{maxSeats}</>
                  : table?.mode === 'inactive' || !table?.mode
                    ? <span className="text-[#93A9C0]">Table Not Assigned, Contact Floor</span>
                    : <>{String(table?.game_type || 'NLH').toUpperCase()} - {table?.stakes || '$1/$2'} - {seatedPlayers.length}/{maxSeats}</>
              }
            </p>
          </div>
          <div className="flex items-center gap-2 max-sm:flex-wrap max-sm:justify-end"><TabletFeedbackControls />
            {!isPreview && !isFullscreen && (
              <SatinButton
                variant="secondary"
                size="sm"
                data-testid="dealer-enter-fullscreen-btn"
                onClick={() => {
                  const root = document.documentElement;
                  const fn = root?.requestFullscreen || root?.webkitRequestFullscreen;
                  if (typeof fn === 'function') {
                    Promise.resolve(fn.call(root)).catch(() => {});
                  }
                }}
                style={{ minHeight: 36, fontSize: 11, fontWeight: 700 }}
              >
                Full Screen
              </SatinButton>
            )}
            {effectiveVenueId && <ActiveFreerollTicker venueId={effectiveVenueId} variant="dealer" />}
            {dealerFreerollCutoffAlert && (
              <div
                role="status"
                data-testid="dealer-freeroll-cutoff-banner"
                data-cutoff-level={dealerFreerollCutoffAlert.level}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 flex-shrink-0 ${
                  dealerFreerollCutoffAlert.level === 'cutoff_5m'
                    ? 'bg-[#C62828] border-[#FFFFFF]/50 text-[#FFFFFF]'
                    : 'bg-[#1054AE] border-[#BDD0E2]/50 text-[#FFFFFF]'
                }`}
              >
                <Clock className="w-3.5 h-3.5 text-[#FFFFFF] flex-shrink-0" aria-hidden="true" />
                <span className="text-xs font-extrabold whitespace-nowrap">
                  {dealerFreerollCutoffAlert.headline}
                </span>
              </div>
            )}
            <CallClock key={requestScope + activeTournamentId} players={displayPlayers} tableNumber={tableNumber} />
            {table?.game?.is_must_move && (
              <div className="bg-[#1054AE]/15 border border-[#1054AE]/30 rounded-lg px-2.5 py-1.5">
                <span className="text-xs font-bold text-[#F2F7FF]">MUST-MOVE</span>
              </div>
            )}
            {tournamentMode && isNextToBreakTable && (
              <div
                data-testid="dealer-next-to-break-badge"
                className="bg-[#EF4444]/20 border border-[#EF4444] rounded-lg px-2.5 py-1.5 flex items-center gap-1"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444]" aria-hidden="true" />
                <span className="text-xs font-extrabold text-[#F2F7FF] uppercase tracking-wide">Next To Break</span>
              </div>
            )}
            {tournamentMode && (
              <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg px-2.5 py-1.5">
                <span className="text-xs font-bold text-[#F2F7FF]">{tournamentMode.players_remaining} Left</span>
              </div>
            )}
            <div className="bg-[#132A42] rounded-lg px-3 py-1.5 flex items-center gap-1.5">
              <Hash className="w-4 h-4 text-[#BDD0E2]" />
              <span className="text-sm font-mono font-bold text-white">{handCount}</span>
            </div>
            {!isPreview && (
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (auditStaffSession) {
                    setAuditDrawerOpen(true);
                  } else {
                    openDealerPinModal('audit');
                  }
                }}
                aria-label="Table Audit Log"
                data-testid="dealer-audit-log-btn"
                style={{ minHeight: 44, minWidth: 44 }}
                className="px-2.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Shield className="w-4 h-4" aria-hidden="true" />
                Audit
              </SatinButton>
            )}
            <button onClick={() => fetchTable()} className="w-11 h-11 rounded-lg flex items-center justify-center active:bg-[#132A42]" aria-label="Refresh"><RefreshCw className="w-5 h-5 text-[#BDD0E2]" /></button>
            <PageHelp
              title={`Table ${tableNumber}`}
              summary="The Dealer Screen For This Table. The Line At The Top Shows The Game, Stakes And Seats Filled, Or The Tournament And Players Left. The Counter Is The Hand Number. Seat And Bust Players From The Seats Below, And Lock The Screen Between Hands."
            />
          </div>
        </div>


        {/* Persistent Offline / Reconnected Status Strip */}
        {(!isOnline || justReconnected) && (
          <div
            role="status"
            aria-live="polite"
            data-testid="dealer-connection-strip"
            className={`px-4 py-2 border-b-2 flex items-center justify-center gap-2 text-xs font-extrabold flex-shrink-0 ${
              !isOnline
                ? 'bg-[#EF4444]/20 border-[#EF4444] text-[#FCA5A5]'
                : 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]'
            }`}
          >
            {!isOnline ? <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" /> : <Wifi className="w-4 h-4 shrink-0" aria-hidden="true" />}
            <span>{!isOnline ? 'Offline - Queued Actions Will Sync' : 'Reconnected - Syncing Table'}</span>
          </div>
        )}

        {/* Feeder Line: Feeder Of T#, the shared order, who is next, and Move Now when a main seat opens */}
        {!tournamentMode && feederStatus && <TabletFeederPanel status={feederStatus} />}

        {/* Outgoing Move Orders Banner */}
        {visibleMoveOrders.length > 0 && (
          <div
            role="region"
            aria-label="Outgoing Move Orders"
            data-testid="dealer-move-order-banner"
            className="bg-[#0A1829] border-b-2 border-[#1054AE] px-4 py-2 space-y-2 flex-shrink-0"
          >
            {visibleMoveOrders.map((order) => {
              const orderKey = String(order.id || `${order.from_seat}-${order.to_table}-${order.to_seat}`);
              return (
                <div
                  key={orderKey}
                  className="rounded-xl border border-[#1054AE] bg-[#1054AE]/20 px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                >
                  <div className="flex items-center gap-2 text-xs font-extrabold text-[#F2F7FF]">
                    <ArrowRightLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      Move Order: Seat {order.from_seat} - {order.player_name || 'Player'} -&gt; Table {order.to_table} Seat {order.to_seat}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <SatinButton
                      variant="primary"
                      size="sm"
                      disabled={printingMoveId === orderKey}
                      onClick={() => handlePrintMoveSlip(order)}
                      style={{ minHeight: 44 }}
                      className="px-2.5 py-1.5 text-xs font-bold inline-flex items-center gap-1"
                    >
                      <Printer className="w-3.5 h-3.5" aria-hidden="true" /> Print Move Slip
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      onClick={() => setDismissedMoveIds((prev) => ({ ...prev, [orderKey]: true }))}
                      aria-label="Dismiss Move Order"
                      style={{ minHeight: 44, minWidth: 44 }}
                      className="p-1.5"
                    >
                      <X className="w-3.5 h-3.5" />
                    </SatinButton>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Room announcements published to TVs, Kiosk & Dealer Tablets (QA wave 2 A23) */}
        {effectiveVenueId && <RoomAnnouncementBanner venueId={effectiveVenueId} compact />}

        {/* Floor-To-Table Directives Banner */}
        {visibleDirectives.length > 0 && (
          <div
            role="region"
            aria-label="Floor Directives"
            data-testid="dealer-directive-banner"
            className="bg-[#0A1829] border-b-2 border-[#1054AE] px-4 py-2.5 space-y-2 flex-shrink-0"
          >
            {visibleDirectives.map((dir) => {
              const isUrgent = dir.priority === 'urgent';
              const sentTime = dir.created_at
                ? new Date(dir.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
                : '';
              return (
                <div
                  key={dir.id}
                  className={`rounded-xl border-2 px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap ${
                    isUrgent
                      ? 'bg-[#EF4444]/15 border-[#EF4444]'
                      : 'bg-[#1054AE]/12 border-[#1054AE]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap mb-0.5">
                      <MessageSquare className={`w-4 h-4 shrink-0 ${isUrgent ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`} aria-hidden="true" />
                      <span className={`text-[11px] font-extrabold uppercase tracking-wider ${isUrgent ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}>
                        {isUrgent ? 'Urgent Floor Directive' : 'Floor Directive'}
                      </span>
                      <span className="text-[11px] font-semibold text-[#BDD0E2]">
                        {dir.sent_by_name || 'Floor Staff'}{sentTime ? ` · ${sentTime}` : ''}
                      </span>
                    </div>
                    <p className="text-sm font-extrabold text-[#F2F7FF] leading-snug">{dir.message}</p>
                  </div>
                  <SatinButton
                    variant={isUrgent ? 'danger' : 'primary'}
                    size="md"
                    disabled={isPreview || ackingDirectiveId === dir.id}
                    onClick={() => acknowledgeDirective(dir)}
                    style={{ minHeight: 44, minWidth: 108 }}
                  >
                    <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                    {ackingDirectiveId === dir.id ? 'Sending...' : 'Got It'}
                  </SatinButton>
                </div>
              );
            })}
          </div>
        )}

        {/* Screen Lock Overlay */}
        {loadError && (
          <div className="px-4">
            <LoadError message={loadError} onRetry={() => fetchTable()} />
          </div>
        )}

        {(screenLocked || pinModalOpen) && (() => {
          const effectivePurpose = screenLocked ? 'unlock' : dealerPinPurpose;
          const pinHeading = effectivePurpose === 'pair'
            ? 'Pair This Tablet'
            : effectivePurpose === 'audit'
              ? 'Verify Staff PIN For Table Audit'
              : effectivePurpose === 'staff_action'
                ? 'Staff PIN Required'
                : 'Screen Locked';
          const pinSub = effectivePurpose === 'pair'
            ? 'Enter Staff 4-Digit PIN To Pair With This Table'
            : effectivePurpose === 'audit'
              ? 'Enter Staff 4-Digit PIN To View Table Audit Log'
              : effectivePurpose === 'staff_action'
                ? `Enter Staff 4-Digit PIN For ${dealerPinActionLabel || 'Staff Action'}`
                : 'Enter Staff 4-Digit PIN To Unlock';
          const pinSubmitLabel = effectivePurpose === 'pair'
            ? 'Verify PIN & Pair Tablet'
            : effectivePurpose === 'audit'
              ? 'Verify PIN & Open Audit'
              : effectivePurpose === 'staff_action'
                ? 'Verify Staff PIN'
                : 'Unlock Screen';
          return (
          <div role="dialog" aria-modal="true" aria-label={`${pinHeading} - Enter Staff PIN`} data-testid="dealer-pin-modal" style={{ zIndex: 100010 }} className="fixed inset-0 z-[100010] bg-black/90 flex items-center justify-center p-5"
          >
            <div ref={pinSheetRef} tabIndex={-1} className="bg-[#0A1829] border-2 border-[#445E77] rounded-2xl p-6 max-w-xs w-full space-y-4 outline-none">
              <div className="text-center">
                <Lock className="w-10 h-10 text-[#F2F7FF] mx-auto mb-2" aria-hidden="true" />
                <h2 className="text-xl font-bold text-white">{pinHeading}</h2>
                <p className="text-xs text-[#BDD0E2] mt-1">{pinSub}</p>
              </div>

              <div className="flex justify-center gap-2" aria-label="PIN Progress">
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className={`w-10 h-12 rounded-xl border-2 flex items-center justify-center ${
                      unlockPin.length > i
                        ? 'bg-[#0C55C0] border-[#1054AE]'
                        : 'bg-[#040D18] border-[#445E77]'
                    }`}
                  >
                    {unlockPin.length > i && <div className="w-2.5 h-2.5 rounded-full bg-white" />}
                  </div>
                ))}
              </div>

              {unlockPinError && (
                <p role="alert" className="text-xs font-semibold text-[#EF4444] text-center">{unlockPinError}</p>
              )}

              <div className="grid grid-cols-3 gap-2" {...PIN_PAD_KEYS}>
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
                  <SatinButton
                    variant="secondary"
                    key={d}
                    type="button"
                    disabled={unlockPinBusy}
                    onClick={() => { if (unlockPin.length < 4) { setUnlockPin((v) => v + d); setUnlockPinError(''); } }}
                    style={{ minHeight: 48 }}
                    className="py-3 rounded-xl border border-[#445E77] text-white text-xl font-bold"
                  >
                    {d}
                  </SatinButton>
                ))}
                <SatinButton
                  variant="danger"
                  type="button"
                  disabled={unlockPinBusy}
                  onClick={() => { setUnlockPin(''); setUnlockPinError(''); }}
                  style={{ minHeight: 48 }}
                  className="py-3 rounded-xl border border-[#445E77] text-[#EF4444] text-xs font-bold"
                >
                  Clear
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  type="button"
                  disabled={unlockPinBusy}
                  onClick={() => { if (unlockPin.length < 4) { setUnlockPin((v) => v + '0'); setUnlockPinError(''); } }}
                  style={{ minHeight: 48 }}
                  className="py-3 rounded-xl border border-[#445E77] text-white text-xl font-bold"
                >
                  0
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  type="button"
                  aria-label="Backspace"
                  disabled={unlockPinBusy}
                  onClick={() => { setUnlockPin((v) => v.slice(0, -1)); setUnlockPinError(''); }}
                  style={{ minHeight: 48 }}
                  className="py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] flex items-center justify-center"
                >
                  <Delete className="w-5 h-5" />
                </SatinButton>
              </div>

              <div className="flex gap-2">
                {!screenLocked && (
                  <SatinButton
                    variant="secondary"
                    type="button"
                    disabled={unlockPinBusy}
                    onClick={() => {
                      setPinModalOpen(false);
                      setUnlockPin('');
                      setUnlockPinError('');
                    }}
                    style={{ minHeight: 48 }}
                    className="flex-1 py-3 rounded-xl text-[#BDD0E2] text-sm font-bold"
                  >
                    Cancel
                  </SatinButton>
                )}
                <SatinButton
                  variant="primary"
                  type="button"
                  onClick={verifyUnlockPin}
                  disabled={unlockPinBusy || unlockPin.length !== 4}
                  style={{ minHeight: 48 }}
                  className={`${!screenLocked ? 'flex-1' : 'w-full'} py-3 rounded-xl text-white text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-1.5`}
                >
                  {unlockPinBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Unlock className="w-4 h-4" />}
                  {pinSubmitLabel}
                </SatinButton>
              </div>
            </div>
          </div>
          );
        })()}

        {!tournamentMode && <CashAlerts players={displayPlayers} />}

        {/* Automatic Red Escalation Alert — Away / TMW & Meal Lock Timer Expired (0:00) */}
        {expiredSeatTimers.length > 0 && (
          <div role="alert" className="bg-[#EF4444]/15 border-b-2 border-[#EF4444] px-4 py-2.5 space-y-2 flex-shrink-0">
            {expiredSeatTimers.map(({ seatNum, info }) => (
              <div key={seatNum} className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 time-warn" />
                  <span className="text-xs font-extrabold text-[#F2F7FF]">
                    Seat {seatNum} ({info.playerName}) · {info.label} Expired 0:00
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={pickupCallSeat === seatNum}
                    onClick={() => callFloorToPickUp(seatNum, info)}
                    data-tone="danger" className="cmd-device-key px-3 py-1.5 rounded-lg text-white text-xs font-extrabold flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {pickupCallSeat === seatNum ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bell className="w-3.5 h-3.5" />}
                    Call Floor To Pick Up
                  </button>
                  <SatinButton variant="secondary"
                    type="button"
                    onClick={() => clearSeatTimer(seatNum)}
                    className="px-2.5 py-1.5 rounded-lg border border-[#445E77] text-[#BDD0E2] text-xs font-bold"
                  >
                    Clear
                  </SatinButton>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className={!isDealerH4hActive ? 'tt-dealer-game' : ''}>
        {tournamentMode && activeTournamentId && !isPreview && (
          <div className="px-4 pt-2 flex-shrink-0">
            <DealerTournamentStatusBanner
              tournamentId={activeTournamentId}
              tableNumber={tableNumber}
              fetchFn={createDealerFetch()}
              hideH4hAction={isDealerH4hActive}
            />
          </div>
        )}
        {/* TOURNAMENT HEADER - level, blinds, level clock, field size */}
        {tournamentMode && (() => {
          const cb = tournamentMode.clock?.current_blinds || {};
          const nb = tournamentMode.clock?.next_blinds || null;
          const isBreak = !!cb.is_break || tournamentMode.on_break;
          const levelText = isBreak
            ? (cb.label || 'Break')
            : `Level ${Number(tournamentMode.clock?.display_level || ((tournamentMode.clock?.current_level || 0) + 1)).toLocaleString()}`;
          const blindsText = (cb.small_blind || cb.big_blind)
            ? `${Number(cb.small_blind || 0).toLocaleString()} / ${Number(cb.big_blind || 0).toLocaleString()}`
            : '--';
          const anteText = cb.ante ? `Ante ${Number(cb.ante).toLocaleString()}` : 'No Ante';
          const nextText = nb && (nb.small_blind || nb.big_blind)
            ? `Next ${Number(nb.small_blind || 0).toLocaleString()} / ${Number(nb.big_blind || 0).toLocaleString()}${nb.ante ? `, Ante ${Number(nb.ante).toLocaleString()}` : ''}`
            : null;
          return (
            <div className="tt-dealer-level cmd-device-band bg-[#0A1829] border-b border-[#445E77] px-4 py-2.5 flex-shrink-0">
              <div className="flex items-center gap-2 mb-2 flex-wrap">
                <Trophy className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                <p className="text-sm font-bold text-[#F2F7FF] truncate flex-1">{tournamentMode.name}</p>
                {unverifiedCount > 0 && (
                  <span
                    data-testid="dealer-awaiting-verification-badge"
                    className="inline-flex items-center gap-1 text-[11px] font-extrabold px-2.5 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444] text-[#FCA5A5]"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444]" aria-hidden="true" />
                    Awaiting Verification ({unverifiedCount})
                  </span>
                )}
                {batchVerifiableCount >= 1 && (
                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={isPreview}
                    onClick={() => setBatchVerifyOpen(true)}
                    data-testid="dealer-verify-roster-btn"
                    style={{ minHeight: 44 }}
                    className="px-3 py-1 text-[11px] font-extrabold"
                  >
                    {copy.verifyRoster} ({batchVerifiableCount})
                  </SatinButton>
                )}
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={isPreview || displayPlayers.length === 0}
                  onClick={() => setChipCountModalOpen(true)}
                  data-testid="dealer-break-chip-count-btn"
                  data-tablet-action="update-stacks"
                  style={{ minHeight: 44 }}
                  className="px-3 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                >
                  <TabletActionIcon action="update-stacks" state={chipCountModalOpen ? 'active' : 'idle'} /> {copy.breakChipCount}
                </SatinButton>
                <TournamentClockButton key={requestScope + activeTournamentId} tournamentId={activeTournamentId}
                  paused={tournamentMode.clock?.clock_state?.status === 'paused' || tournamentMode.status === 'paused'}
                  running={tournamentMode.clock?.clock_state?.status === 'running'} seconds={levelRemaining} />
                {isToolOn(tabletToolSwitches, 'color_up_raceoff') && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setColorUpRaceOffOpen(true)}
                  data-testid="dealer-color-up-raceoff-btn"
                  style={{ minHeight: 44 }}
                  className="px-3 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                >
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" /> Color-Up Race-Off
                </SatinButton>
                )}
                <SatinButton
                  variant={momentDrawerOpen ? 'primary' : 'secondary'}
                  size="sm"
                  pressed={momentDrawerOpen}
                  disabled={isPreview}
                  onClick={() => setMomentDrawerOpen((v) => !v)}
                  data-testid="dealer-tag-moment-toggle"
                  style={{ minHeight: 44 }}
                  className="px-3 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                >
                  <Radio className="w-3.5 h-3.5" aria-hidden="true" /> Tag Moment
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  disabled={isPreview}
                  onClick={() => {
                    const firstSeated = displayPlayers.find((pl) => pl && pl.status !== 'eliminated');
                    setBagProofEntryId(firstSeated ? String(firstSeated.entry_id || firstSeated.id || '') : '');
                    setBagProofChips(firstSeated?.current_chips ? String(firstSeated.current_chips) : '');
                    setBagProofDealerBadge(currentDealer?.badge_code || currentDealer?.name || '');
                    setBagProofPlayerPin('');
                    setBagPhotoProofOpen(true);
                  }}
                  data-testid="dealer-bag-photo-proof-btn"
                  style={{ minHeight: 44 }}
                  className="px-3 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                >
                  <Camera className="w-3.5 h-3.5" aria-hidden="true" /> Bag Photo &amp; PIN
                </SatinButton>
                {effectiveDealerShotClockEnabled && (
                  <SatinButton
                    variant={dealerShotClockSec !== null && dealerShotClockSec <= 10 ? 'danger' : 'primary'}
                    size="sm"
                    onClick={() => {
                      if (dealerShotClockSec !== null) {
                        setDealerShotClockCollapsed(false);
                      } else {
                        startDealerShotClock();
                      }
                    }}
                    data-testid="dealer-shot-clock-btn"
                    data-tablet-action="shot-clock"
                    style={{ minHeight: 44 }}
                    className="px-3 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                  >
                    <TabletActionIcon action="shot-clock" state={dealerClock.phase} seconds={dealerShotClockSec}
                      duration={dealerClock.totalSeconds || dealerShotClockCfg.seconds} />
                    {dealerShotClockSec !== null
                      ? `Shot Clock: ${dealerShotClockSec}s`
                      : `Shot Clock (${dealerShotClockCfg.seconds}s)`}
                    {dealerFleetShotClockActive && (
                      <span className="ml-1 px-1.5 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[9px] font-extrabold text-[#F2F7FF]">
                        Fleet
                      </span>
                    )}
                  </SatinButton>
                )}
                {isBreak && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/30 text-[#F2F7FF]">On Break</span>
                )}
              </div>
              <div className="grid grid-cols-4 gap-2">
                <div className="bg-[#040D18] rounded-lg px-2 py-1.5 text-center">
                  <p className="text-[9px] uppercase tracking-wider text-[#BDD0E2]">{isBreak ? 'Status' : 'Level'}</p>
                  <p className="text-sm font-bold text-white truncate">{levelText}</p>
                </div>
                <div className="bg-[#040D18] rounded-lg px-2 py-1.5 text-center">
                  <p className="text-[9px] uppercase tracking-wider text-[#BDD0E2]">Blinds</p>
                  <p className="text-sm font-bold text-white truncate">{isBreak ? '--' : blindsText}</p>
                  <p className="text-[9px] text-[#BDD0E2] truncate">{isBreak ? 'Play Resumes Soon' : anteText}</p>
                </div>
                <div className="bg-[#040D18] rounded-lg px-2 py-1.5 text-center">
                  <p className="text-[9px] uppercase tracking-wider text-[#BDD0E2]">Time Left</p>
                  <p className="text-sm font-mono font-bold text-[#F2F7FF]">
                    {levelRemaining === null || levelRemaining === undefined ? '--:--' : formatCountdown(levelRemaining)}
                  </p>
                </div>
                <div className="bg-[#040D18] rounded-lg px-2 py-1.5 text-center">
                  <p className="text-[9px] uppercase tracking-wider text-[#BDD0E2]">Players</p>
                  <p className="text-sm font-bold text-white">{Number(tournamentMode.players_remaining || 0).toLocaleString()}</p>
                  <p className="text-[9px] text-[#BDD0E2] truncate">Avg {Number(tournamentMode.average_stack || 0).toLocaleString()}</p>
                </div>
              </div>
              {nextText && !isBreak && (
                <p className="text-[10px] text-[#BDD0E2] mt-1.5 text-center">{nextText}</p>
              )}
              {momentDrawerOpen && (
                <div
                  data-testid="dealer-feature-moment-strip"
                  className="mt-2 rounded-xl px-3 py-2 bg-[#0D192E] border border-[#1054AE] flex items-center justify-between gap-2 flex-wrap"
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                      1-Tap Feature Moment
                    </span>
                    <select
                      aria-label="Feature Moment Seat Selector"
                      value={momentSeatNum}
                      onChange={(e) => setMomentSeatNum(e.target.value)}
                      className="min-h-[36px] px-2.5 rounded-lg bg-[#0A1829] border border-[#445E77] text-xs font-bold text-[#F2F7FF]"
                    >
                      <option value="">Table {tableNumber}</option>
                      {displayPlayers
                        .filter((pl) => pl && pl.status !== 'eliminated')
                        .map((pl) => (
                          <option key={pl.seat_number} value={String(pl.seat_number)}>
                            S{pl.seat_number} · {pl.player_name || `Seat ${pl.seat_number}`}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {[
                      { key: 'all_in', label: 'All-In' },
                      { key: 'double_up', label: 'Double-Up' },
                      { key: 'knockout', label: 'Knockout' },
                      { key: 'mystery_pull', label: 'Mystery Pull' },
                    ].map((m) => (
                      <SatinButton
                        key={m.key}
                        variant="primary"
                        size="sm"
                        disabled={isPreview || Boolean(taggingMomentKey)}
                        data-testid={`dealer-tag-moment-${m.key}`}
                        onClick={async () => {
                          if (isPreview || !tournamentMode?.tournament_id || taggingMomentKey) return;
                          const matched = momentSeatNum
                            ? displayPlayers.find((pl) => String(pl?.seat_number) === String(momentSeatNum))
                            : null;
                          setTaggingMomentKey(m.key);
                          try {
                            const res = await createDealerFetch()(
                              `/api/commander/tournaments/${encodeURIComponent(tournamentMode.tournament_id)}/clock`,
                              {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                  action: 'tag_feature_moment',
                                  moment_type: m.key,
                                  label: m.label,
                                  summary: `${m.label} At Table ${tableNumber}${matched?.player_name ? ` (${matched.player_name})` : ''}`,
                                  table_number: Number(tableNumber),
                                  seat_number: matched?.seat_number ?? (momentSeatNum ? Number(momentSeatNum) : null),
                                  player_name: matched?.player_name || null,
                                }),
                              }
                            );
                            const json = await readJson(res);
                            if (res.ok && json?.success !== false) {
                              broadcastChange('tournaments');
                              setToast({
                                type: 'success',
                                text: `Tagged ${m.label} On Table ${tableNumber}${matched?.player_name ? ` (${matched.player_name})` : ''}`,
                              });
                            } else {
                              setToast({ type: 'error', text: apiMessage(json, 'Could Not Tag Feature Moment.') });
                            }
                          } catch {
                            setToast({ type: 'error', text: 'Network Error Tagging Feature Moment.' });
                          } finally {
                            setTaggingMomentKey('');
                          }
                        }}
                        style={{ minHeight: 38 }}
                        className="px-3 py-1 text-[11px] font-extrabold"
                      >
                        {taggingMomentKey === m.key ? 'Tagging...' : m.label}
                      </SatinButton>
                    ))}
                  </div>
                </div>
              )}
              {(isBreak || ['break', 'paused'].includes(String(tournamentMode.status || '').toLowerCase()) || tournamentMode.clock?.clock_state?.status === 'paused') && (() => {
                const allBreakReady = Boolean(breakReadiness.dealer_seated && breakReadiness.color_up_verified && breakReadiness.bags_unbagged);
                return (
                  <div
                    data-testid="dealer-break-readiness-strip"
                    className={`mt-2 rounded-xl px-3 py-2 bg-[#0D192E] border flex items-center justify-between gap-2 flex-wrap ${
                      allBreakReady ? 'border-[#1054AE]' : 'border-[#445E77]'
                    }`}
                  >
                    <span className={`text-[11px] font-extrabold uppercase tracking-wider ${allBreakReady ? 'text-[#F2F7FF]' : 'text-[#A9BDD1]'}`}>
                      {allBreakReady ? 'Break-End Ready' : 'Break-End Readiness'}
                    </span>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {[
                        { key: 'dealer_seated', label: 'Dealer Seated' },
                        { key: 'color_up_verified', label: 'Color-Up Verified' },
                        { key: 'bags_unbagged', label: 'Bags Unbagged' },
                      ].map((item) => {
                        const checked = Boolean(breakReadiness[item.key]);
                        return (
                          <SatinButton
                            key={item.key}
                            variant={checked ? 'primary' : 'secondary'}
                            size="sm"
                            pressed={checked}
                            disabled={isPreview || breakReadinessBusy}
                            onClick={() => toggleDealerBreakReadiness(item.key)}
                            style={{ minHeight: 36 }}
                            className="px-2.5 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                          >
                            {checked && <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}
                            {item.label}
                          </SatinButton>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
              {/* Wave 5 Compact Table Action Bar (fixed bottom-left collapsible pill so .tt-dealer-board height stays untouched) */}
              <div
                data-testid="dealer-wave5-action-bar"
                style={{ position: 'fixed', bottom: 8, left: 10, zIndex: 45, maxWidth: 'calc(100vw - 20px)' }}
                className="rounded-xl px-2 py-1.5 bg-[#0D192E] border border-[#445E77] flex items-center gap-1.5 flex-wrap shadow-lg"
              >
                <SatinButton
                  variant={wave5DrawerOpen ? 'primary' : 'secondary'}
                  size="sm"
                  data-testid="dealer-w5-toggle-btn"
                  onClick={() => setWave5DrawerOpen((v) => !v)}
                  style={{ minHeight: 32 }}
                  className="px-2.5 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                >
                  <Bell className="w-3.5 h-3.5" aria-hidden="true" /> {wave5DrawerOpen ? 'Hide Floor Tools' : 'Floor Tools'}
                </SatinButton>
                {wave5DrawerOpen && (
                <>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={isPreview || Boolean(wave5ActionBusy)}
                    data-testid="dealer-w5-call-floor-btn"
                    data-tablet-action="floor"
                    onClick={() => handleDealerWave5FloorDispatch('floor_call', 'Floor Call')}
                    style={{ minHeight: 36 }}
                    className="px-2.5 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                  >
                    <TabletActionIcon action="floor" state={wave5ActionBusy === 'floor_call' ? 'busy' : 'idle'} /> Call Floor
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={isPreview || Boolean(wave5ActionBusy)}
                    data-testid="dealer-w5-chip-fill-btn"
                    data-tablet-action="chips"
                    onClick={() => handleDealerWave5FloorDispatch('chip_fill', 'Chip Fill')}
                    style={{ minHeight: 36 }}
                    className="px-2.5 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                  >
                    <TabletActionIcon action="chips" state={wave5ActionBusy === 'chip_fill' ? 'busy' : 'idle'} /> Chip Fill
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={isPreview || Boolean(wave5ActionBusy)}
                    data-testid="dealer-w5-color-up-runner-btn"
                    onClick={() => handleDealerWave5FloorDispatch('color_up_runner', 'Color-Up Runner')}
                    style={{ minHeight: 36 }}
                    className="px-2.5 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" /> Color-Up Runner
                  </SatinButton>
                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={isPreview}
                    data-testid="dealer-w6-chip-race-btn"
                    onClick={() => setChipRaceWizardOpen(true)}
                    style={{ minHeight: 36 }}
                    className="px-2.5 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                  >
                    <Sparkles className="w-3.5 h-3.5" aria-hidden="true" /> Chip-Race Wizard
                  </SatinButton>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span
                    data-testid="dealer-w5-mixed-game-pill"
                    className="px-2.5 py-1 rounded-full bg-[#0D192E] border border-[#1054AE] text-[11px] font-extrabold text-[#F2F7FF]"
                  >
                    {dealerWave5MixedState.active_game} · Next: {dealerWave5MixedState.next_game}
                  </span>
                  <SatinButton
                    variant="primary"
                    size="sm"
                    disabled={isPreview || Boolean(wave5ActionBusy)}
                    data-testid="dealer-w5-advance-mixed-btn"
                    onClick={handleDealerWave5AdvanceMixedGame}
                    style={{ minHeight: 36 }}
                    className="px-2.5 py-1 text-[11px] font-extrabold"
                  >
                    Advance Game
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={isPreview || Boolean(wave5ActionBusy)}
                    data-testid="dealer-w5-break-chips-btn"
                    data-tablet-action="update-stacks"
                    onClick={handleDealerWave5SubmitBreakChips}
                    style={{ minHeight: 36 }}
                    className="px-2.5 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                  >
                    <TabletActionIcon action="update-stacks" state={wave5ActionBusy === 'submit_break_chips' ? 'busy' : 'idle'} /> Break Chip Count
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    disabled={isPreview}
                    data-testid="dealer-w5-tag-team-swap-btn"
                    onClick={handleDealerWave5TagTeamSwap}
                    style={{ minHeight: 36 }}
                    className="px-2.5 py-1 text-[11px] font-extrabold inline-flex items-center gap-1"
                  >
                    <Users className="w-3.5 h-3.5" aria-hidden="true" /> Tag-Team: {dealerWave5TagState.active_player_name}
                  </SatinButton>
                </div>
                </>
                )}
              </div>
            </div>
          );
        })()}

        {/* SYNCHRONIZED HAND-FOR-HAND GIANT DEALER TAP CONTROL */}
        {isDealerH4hActive && (() => {
          const parsedTableNum = parseInt(tableNumber, 10);
          const completedTables = asArray(h4hState?.completed_tables).map((t) => Number(t));
          const activeTables = asArray(h4hState?.active_tables);
          const isThisTableComplete = completedTables.includes(parsedTableNum);
          const completedCount = h4hState?.completed_count ?? completedTables.length;
          const totalTables = h4hState?.total_tables ?? (activeTables.length || tournamentMode?.tables?.length || 0);
          const allTablesComplete = Boolean(h4hState?.all_tables_complete);
          const roundNumber = Math.max(1, Number(h4hState?.round_number) || 1);
          return (
            <div className="cmd-device-band bg-[#0A1829] border-b-2 border-[#1054AE]/50 px-4 py-3 flex-shrink-0 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <Hand className="w-5 h-5 text-[#F2F7FF]" />
                  <span className="text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                    Hand-For-Hand · Round #{roundNumber}
                  </span>
                </div>
                <span className={`px-2.5 py-1 rounded-full text-xs font-extrabold border ${
                  allTablesComplete
                    ? 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]'
                    : 'bg-[#132A42] border-[#445E77] text-[#F2F7FF]'
                }`}>
                  {completedCount} Of {totalTables} Tables Complete
                </span>
              </div>
              <SatinButton variant="primary"
                type="button"
                disabled={h4hBusy}
                onClick={toggleDealerHandForHand}
                data-testid="dealer-h4h-complete-btn"
                className={`w-full min-h-[72px] px-5 py-4 rounded-2xl border-2 text-lg font-extrabold flex items-center justify-center gap-3 active:scale-[0.98] transition-all disabled:opacity-60 ${
                  isThisTableComplete
                    ? 'border-[#F2F7FF] text-white'
                    : 'border-[#1054AE] text-white'
                }`}
              >
                {h4hBusy ? (
                  <Loader2 className="w-6 h-6 animate-spin" />
                ) : isThisTableComplete ? (
                  <CheckCircle2 className="w-6 h-6" />
                ) : (
                  <Hand className="w-6 h-6" />
                )}
                <div className="text-left">
                  <span className="block leading-tight">
                    {isThisTableComplete ? 'Hand Complete' : 'Hand In Progress'}
                  </span>
                  <span className="block text-xs font-semibold text-[#F2F7FF]/90">
                    {isThisTableComplete
                      ? (allTablesComplete ? 'All Tables Complete - Wait For Floor' : 'Tap To Revert To Hand In Progress')
                      : 'Tap When Hand Is Complete'}
                  </span>
                </div>
              </SatinButton>
            </div>
          );
        })()}

        {/* SEAT MAP */}
        <div className="tt-dealer-map" style={tabletOps?.table_background && tabletOps.table_background !== 'black-diamond' ? clubArenaRoomStyle(tabletRoomStyle(tabletOps.table_background)) : undefined}>
          <div className="tt-dealer-board">
            <ClubArenaTableFelt tabletTheme={tabletTheme(tabletOps?.table_theme)} />
            <div className="tt-dealer-person" style={{ left: dealerPos.left }}>
              <SeatPortrait player={{ avatar_url: currentDealer?.photo_url }} />
              <b>{currentDealer?.name || 'Dealer'}</b>
              <span className="tt-dealer-label">
                Dealer
                {currentDealer?.started_at && (() => {
                  const startMs = Date.parse(currentDealer.started_at);
                  if (!Number.isFinite(startMs)) return null;
                  const mins = Math.max(0, Math.floor((timerNowMs - startMs) / 60000));
                  return (
                    <span style={{ marginLeft: 4, fontWeight: 700, color: mins >= 35 ? '#EF4444' : '#BDD0E2' }}>
                      · {mins}m
                    </span>
                  );
                })()}
              </span>
            </div>
            {/* Dealer Position - center of table */}
            <div className="tt-dealer-center absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-center flex flex-col items-center gap-2">
              <TabletFeltIdentity venueName={clubName} tournament={tournamentDetails || tournamentMode} tournamentName={tournamentMode?.name} isTournament={Boolean(tournamentMode)} gameName={table?.game_type} stakes={table?.stakes} gameTitle={table?.game_title} />
              {breakTimer && <p className="text-sm font-mono font-bold text-[#F2F7FF]">Break {Math.floor(breakSeconds / 60)}:{(breakSeconds % 60).toString().padStart(2, '0')}</p>}
              {/* Dealer Scan Button - unified Pointer Events (zero touch+mouse double-fire) */}
              <SatinButton variant="primary"
                onPointerDown={() => {
                  dealerLongPressRef.current = setTimeout(() => {
                    dealerLongPressRef.current = 'fired';
                    setDealerPushMenu(true);
                  }, 550);
                }}
                onPointerUp={() => {
                  if (dealerLongPressRef.current !== 'fired') {
                    clearTimeout(dealerLongPressRef.current);
                    if (!currentDealer) {
                      setDealerScanMode(true);
                      setTournamentPlayerScanMode(false);
                      setScannerOpen(true);
                      setTargetSeat(null);
                      setScanError('');
                      setScannedMember(null);
                      setManualCode('');
                    } else {
                      setDealerPushMenu(true);
                    }
                  }
                  dealerLongPressRef.current = null;
                }}
                onPointerCancel={() => {
                  clearTimeout(dealerLongPressRef.current);
                  dealerLongPressRef.current = null;
                }}
                onContextMenu={e => e.preventDefault()}
                style={{ minHeight: 44 }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 select-none ${currentDealer
                  ? 'border border-[#1054AE]/40 text-[#F2F7FF]'
                  : 'border border-[#1054AE]/40 text-[#F2F7FF] animate-pulse'
                  }`}>
                <ScanLine className="w-3.5 h-3.5" />
                {currentDealer ? currentDealer.name?.split(' ')[0] : 'Scan Dealer'}
              </SatinButton>
              {/* Lock Screen Button - in dealer position */}
              <SatinButton variant={screenLocked ? 'danger' : 'secondary'} onClick={() => {
                if (!screenLocked) {
                  openDealerPinModal('unlock');
                }
              }}
                style={{ minHeight: 44, minWidth: 44 }}
                className={`px-3 py-1 rounded-lg text-xs font-semibold flex items-center gap-1 select-none ${screenLocked ? 'border border-[#EF4444]/40 text-[#EF4444]' : 'border border-[#5A7590]/40 text-[#9FB3C8]'}`}>
                {screenLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                {screenLocked ? 'Locked' : 'Lock'}
              </SatinButton>
            </div>

            {/* Dealer Push / Break Menu (with outside-click backdrop) */}
            {dealerPushMenu && (
              <>
                <div
                  className="absolute inset-0 z-20"
                  onClick={() => setDealerPushMenu(false)}
                  aria-hidden="true"
                />
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-30 bg-[#0A1829] border border-[#445E77] rounded-xl shadow-2xl p-3 w-52 space-y-1.5">
                  <p className="text-xs text-[#BDD0E2] mb-1 text-center font-semibold">Dealer Actions</p>
                  <SatinButton variant="primary" onClick={() => {
                    setDealerPushMenu(false);
                    setDealerScanMode(true);
                    setTournamentPlayerScanMode(false);
                    setScannerOpen(true);
                    setTargetSeat(null);
                    setScanError('');
                    setScannedMember(null);
                    setManualCode('');
                  }}
                    className="w-full py-2.5 rounded-lg text-white text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#0A4AA8]">
                    <Camera className="w-4 h-4" /> Scan New Dealer
                  </SatinButton>
                  {currentDealer && (
                    <>
                      <SatinButton variant="secondary" onClick={() => handleDealerRotationAction('push')} disabled={isPreview || quickCallBusy !== ''}
                        className="w-full py-2.5 rounded-lg border border-[#445E77] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#1B3753] disabled:opacity-50">
                        <ArrowRightLeft className="w-4 h-4" /> Push Off Table
                      </SatinButton>
                    </>
                  )}
                  <SatinButton variant="secondary" onClick={() => setDealerPushMenu(false)}
                    className="w-full py-2 rounded-lg text-[#BDD0E2] text-xs font-medium active:bg-[#1B3753]">
                    Cancel
                  </SatinButton>
                </div>
              </>
            )}
            {seatPositions.map(({ left, top }, index) => {
              const pos = { seat: index + 1 };
              const player = displayPlayers.find(p => p.seat_number === pos.seat);
              const isEmpty = !player;
              const t = player?.has_time_clock === true ? player.time_remaining : null;
              const pStatus = player?.session_status || player?.status || 'active';
              const isPaused = pStatus === 'paused';
              const isMealBreak = pStatus === 'meal_break';
              const isLow = !isPaused && !isMealBreak && t !== null && t !== undefined && t <= 900 && t > 0;
              const isCritical = !isPaused && !isMealBreak && t !== null && t !== undefined && t <= 300 && t > 0;
              const isExpired = !isPaused && !isMealBreak && t !== null && t !== undefined && t <= 0;
              const isPendingVerify = Boolean(tournamentMode && isTournamentSeatPending(player));
              const isIncomingMove = Boolean(tournamentMode && player?.incoming_move === true);
              const isAbsentBlinded = Boolean(tournamentMode && player?.absent_marked === true);
              const rawSeatPenalty = tournamentMode
                ? (
                  player?.penalty
                  || player?.active_penalty
                  || player?.metadata?.penalty
                  || matchDealerPenaltyToSeat(pos.seat, player, dealerActiveWave5Penalties, Number(tableNumber))
                  || null
                )
                : null;
              const seatPenaltyState = rawSeatPenalty && isDealerPenaltyActiveRecord(rawSeatPenalty)
                ? evaluatePlayerPenaltyState({
                    penaltyType: rawSeatPenalty.penalty_type || rawSeatPenalty.type || '1_orbit',
                    tableSeats: Number(table?.max_seats || 9),
                    handsElapsed: Number(rawSeatPenalty.hands_elapsed || 0),
                    startedAtMs: Number(rawSeatPenalty.started_at_ms || (rawSeatPenalty.started_at ? Date.parse(rawSeatPenalty.started_at) : 0)) || 0,
                    priorPenaltyCount: Number(rawSeatPenalty.prior_penalty_count || 0),
                    reason: rawSeatPenalty.reason || '',
                  })
                : null;
              const isSeatPenalized = Boolean(seatPenaltyState?.is_active);
              const seatEntryId = player?.entry_id || player?.id || '';
              const isSyncingVerify = Boolean(seatEntryId && pendingSyncEntryIds.has(String(seatEntryId)));
              const incomingHold = isEmpty ? (incomingHoldsBySeat.get(pos.seat) || null) : null;
              const holdExpiresMs = incomingHold?.hold_expires_at ? Date.parse(incomingHold.hold_expires_at) : NaN;
              const holdRemSec = Number.isFinite(holdExpiresMs) && timerNowMs !== null
                ? Math.max(0, Math.ceil((holdExpiresMs - timerNowMs) / 1000))
                : null;
              const holdExpired = Boolean(incomingHold && Number.isFinite(holdExpiresMs) && timerNowMs !== null && holdRemSec <= 0);
              const isMustMoveHold = Boolean(incomingHold && (incomingHold.is_must_move || incomingHold.source === 'must_move'));
              const seatVariant = isPendingVerify
                ? 'secondary'
                : (isExpired || isCritical)
                  ? 'danger'
                  : 'primary';
              const missedBlinds = Number(player?.missed_blinds) || 0;
              const activeSeatTimer = seatTimers[String(pos.seat)] || null;
              const seatTimerRem = activeSeatTimer && timerNowMs !== null
                ? Math.max(0, Math.ceil((activeSeatTimer.expiresAt - timerNowMs) / 1000))
                : null;
              const seatTimerExpired = Boolean(activeSeatTimer && timerNowMs !== null && seatTimerRem <= 0);
              return (
                <div key={pos.seat} className="tt-dealer-seat absolute flex flex-col items-center" data-seat={pos.seat} data-empty={isEmpty}
                  {...playerPress(`seat:${pos.seat}`, () => { tabletFeedback('tap'); if (tournamentMode) setTournamentActionPlayer(player); else setAddTimePlayer(player); }, isEmpty)}
                  role={player ? 'button' : undefined} tabIndex={player ? 0 : undefined} aria-haspopup={player ? 'dialog' : undefined}
                  aria-label={player ? `Seat ${pos.seat}: ${player.player_name}. Hold For Player Actions` : undefined}
                  onKeyDown={(event) => { if (player && event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) { event.preventDefault(); if (tournamentMode) setTournamentActionPlayer(player); else setAddTimePlayer(player); } }}
                  data-rail={top === '41%' ? 'upper' : top === '59%' ? 'lower' : undefined}
                  style={{ left, top: ((parseFloat(top) - 18) / 64 * 100) + '%', transform: 'translate(-50%, -50%)' }}>
                  <span className="tt-seat-number">{pos.seat}</span>
                  {isEmpty ? (
                    <SatinButton variant="secondary" onClick={() => openScanner(pos.seat, { tournamentScan: Boolean(tournamentMode) })}
                      aria-label={`Seat ${pos.seat} Open - Scan A Player In`}
                      className={`w-14 h-14 rounded-full border-2 border-dashed flex items-center justify-center ${tournamentMode ? 'border-[#445E77] active:bg-[#132A42]' : 'border-[#445E77] active:bg-[#132A42]'
                        }`}>
                      <ScanLine className="w-5 h-5 text-[#BDD0E2]" />
                    </SatinButton>
                  ) : (
                    <SatinButton variant={seatVariant}
                      aria-label={`Seat ${pos.seat} - ${player.player_name || 'Player'}${isPendingVerify ? ' - Awaiting Arrival Check' : isMealBreak ? ' - Meal Break' : isPaused ? ' - Paused' : ''}`}
                      style={isPendingVerify ? { borderColor: '#FCA5A5', boxShadow: '0 0 0 2px rgba(239,68,68,0.55)' } : undefined}
                      onClick={() => tournamentMode ? setTournamentActionPlayer(player) : setAddTimePlayer(player)}
                      className={`tt-player-avatar relative w-14 h-14 rounded-full flex items-center justify-center border-2 select-none ${isPendingVerify
                        ? 'border-[#FCA5A5]'
                        : tournamentMode
                          ? 'border-[#1054AE]/60'
                          : isPaused || isMealBreak ? 'border-[#1054AE]/60'
                            : isExpired ? 'border-[#EF4444]/80'
                              : isCritical ? 'border-[#EF4444]/60'
                                : isLow ? 'border-[#FCA5A5]/70'
                                  : 'border-[#1054AE]/60'
                        }`}>
                      <SeatPortrait player={player} seat={pos.seat} />
                      {!tournamentMode && missedBlinds > 0 && (
                        <span className="absolute -top-1 -right-1 px-1.5 py-0.5 rounded-full bg-[#EF4444] text-white text-[10px] font-black border border-[#040D18]">
                          {missedBlinds}
                        </span>
                      )}
                    </SatinButton>
                  )}
                  {player && <span className="tt-dealer-name" title={player.player_name}>{player.player_name || 'Player'}</span>}
                  {isSeatPenalized && (
                    <span
                      data-testid={`seat-penalty-badge-${pos.seat}`}
                      className="mt-0.5 px-1.5 py-0.5 rounded-full bg-[#0D192E] border border-[#EF4444] text-[9px] font-extrabold uppercase tracking-wide text-[#FCA5A5] whitespace-nowrap"
                    >
                      {seatPenaltyState.sitting_out_banner}
                    </span>
                  )}
                  {incomingHold && (
                    <div className="flex flex-col items-center gap-1 mt-1 bg-[#0A1829]/95 border border-[#1054AE] rounded-lg px-2 py-1 z-10">
                      <span className="text-[9px] font-extrabold text-[#F2F7FF] uppercase whitespace-nowrap">
                        {isMustMoveHold ? 'Must Move' : 'Incoming - Waitlist'}
                      </span>
                      <span className="text-[10px] font-bold text-[#F2F7FF] max-w-[84px] truncate">
                        {incomingHold.player_name || 'Player'}
                      </span>
                      <span className={`text-[9px] font-mono font-extrabold ${holdExpired ? 'text-[#FCA5A5]' : 'text-[#BDD0E2]'}`}>
                        {holdExpired ? copy.holdExpired : holdRemSec !== null ? `${formatCountdown(holdRemSec)} Hold` : 'Hold'}
                      </span>
                      <div className="flex items-center gap-1">
                        <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={isPreview || Boolean(holdActionBusyKey)}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSeatHoldAction(incomingHold, 'hold_arrived');
                          }}
                          style={{ minHeight: 44 }}
                          className="px-2 text-[10px] font-extrabold"
                        >
                          {copy.arrived}
                        </SatinButton>
                        {(holdExpired || hasStaffSess) && (
                          <SatinButton
                            variant="danger"
                            size="sm"
                            disabled={isPreview || Boolean(holdActionBusyKey)}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSeatHoldAction(incomingHold, 'hold_release_expired');
                            }}
                            style={{ minHeight: 44 }}
                            className="px-2 text-[10px] font-extrabold"
                          >
                            {copy.release}
                          </SatinButton>
                        )}
                      </div>
                    </div>
                  )}
                  {(isPendingVerify || isIncomingMove || isAbsentBlinded) && (
                    <div className="tt-dealer-verify flex flex-col items-center gap-0.5 mt-0.5">
                      {isIncomingMove && (
                        <span className="text-[9px] font-extrabold uppercase tracking-wide text-[#F2F7FF] bg-[#1054AE]/25 border border-[#1054AE] px-1.5 py-0.5 rounded-full">
                          {copy.incomingMove}
                        </span>
                      )}
                      {isAbsentBlinded && (
                        <span className="text-[9px] font-extrabold uppercase tracking-wide text-[#FCA5A5] bg-[#EF4444]/15 border border-[#EF4444]/70 px-1.5 py-0.5 rounded-full">
                          {copy.blindedOff}
                        </span>
                      )}
                      {isPendingVerify && !isIncomingMove && !isAbsentBlinded && (
                        <span className="text-[9px] font-extrabold uppercase tracking-wide text-[#FCA5A5] bg-[#EF4444]/15 border border-[#EF4444]/70 px-1.5 py-0.5 rounded-full">
                          {copy.pendingVerify}
                        </span>
                      )}
                      {isSyncingVerify ? (
                        <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                          {copy.syncing}
                        </span>
                      ) : (
                        <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={isPreview || verifyingEntryId === seatEntryId}
                          onClick={(e) => {
                            e.stopPropagation();
                            verifyTournamentPlayer(player);
                          }}
                          aria-label={`Verify ${player.player_name || 'Player'} At Seat ${pos.seat}`}
                          className="px-2.5 py-1 rounded-md text-[10px] font-extrabold"
                          style={{ minHeight: 44, minWidth: 44 }}
                        >
                          {verifyingEntryId === seatEntryId ? '...' : copy.verify}
                        </SatinButton>
                      )}
                    </div>
                  )}
                  {!tournamentMode && player && (isPaused || isMealBreak) && (
                    <span className="text-[10px] font-bold text-[#F2F7FF] uppercase">
                      {isMealBreak ? 'Meal' : 'Paused'}
                    </span>
                  )}
                  {activeSeatTimer && seatTimerRem !== null && (
                    <span className={`text-[10px] font-mono font-extrabold px-1.5 py-0.5 rounded-full mt-0.5 ${
                      seatTimerExpired
                        ? 'bg-[#EF4444] text-white time-warn'
                        : 'bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40'
                    }`}>
                      {seatTimerExpired ? 'PICK UP 0:00' : `${activeSeatTimer.shortLabel} ${formatCountdown(seatTimerRem)}`}
                    </span>
                  )}
                  {/* Cash mode: time remaining */}
                  {!tournamentMode && player && t !== null && t !== undefined && (
                    <span data-urgent={cashClockUrgent(player, t, pStatus)} className={`tt-cash-time text-xs font-mono font-bold ${isPaused || isMealBreak ? 'text-[#F2F7FF]' : isExpired ? 'text-[#EF4444]' : isCritical ? 'text-[#EF4444]' : isLow ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                      {isExpired ? 'EXPIRED' : formatCountdown(t)}
                    </span>
                  )}
                  {/* Tournament mode: chip count & live PKO bounty value */}
                  {player && player.current_chips != null && Number.isFinite(Number(player.current_chips)) && (
                    <span className="text-xs font-mono text-[#F2F7FF]">
                      {Number(player.current_chips).toLocaleString()} Chips
                    </span>
                  )}
                  {tournamentMode && player && resolveSeatBountyValue(player) > 0 && (
                    <span
                      data-testid={`seat-bounty-badge-${pos.seat}`}
                      className="text-[10px] font-extrabold px-1.5 py-0.5 rounded-full bg-[#1054AE]/30 border border-[#1054AE] text-[#F2F7FF] mt-0.5 whitespace-nowrap"
                    >
                      Bounty {formatTournamentCurrency(resolveSeatBountyValue(player), tournamentCurrency)}
                    </span>
                  )}
                  {!tournamentMode && player?.membership_required === true && player?.membership_tier && player.membership_tier !== 'standard' && (
                    <div className="w-2 h-2 rounded-full absolute -top-0.5 -right-0.5" style={{ backgroundColor: TIER_COLORS[player.membership_tier] || '#BDD0E2' }} />
                  )}
                  {isEmpty && <><span className="tt-dealer-name">Open Seat</span><span className="tt-seat-open-hint">Tap To Seat</span></>}
                </div>
              );
            })}
          </div>
        </div>

        </div>

        {/* Seated Players List */}
        {seatedPlayers.length > 0 && (
          <div className="bg-[#0A1829] border-t border-[#445E77] px-4 py-2 max-h-44 overflow-y-auto">
            <div className="space-y-1">
              {[...displayPlayers].sort((a, b) => tournamentMode
                ? (a.seat_number - b.seat_number)
                : (a.time_remaining ?? Infinity) - (b.time_remaining ?? Infinity)
              ).map(player => {
                const t = player.time_remaining;
                const isLow = t !== null && t !== undefined && t <= 900 && t > 0;
                const isCritical = t !== null && t !== undefined && t <= 300 && t > 0;
                const isExpired = t !== null && t !== undefined && t <= 0;
                const isBusting = bustingOut?.seat_number === player.seat_number;
                return (
                  <div key={player.session_id || player.seat_number}
                    className={`flex items-center gap-2 px-3 py-1.5 rounded-lg ${isBusting ? 'bg-[#EF4444]/20' :
                      isExpired ? 'bg-[#EF4444]/10' : isCritical ? 'bg-[#EF4444]/5' : isLow ? 'bg-[#1054AE]/5' : 'bg-[#132A42]/30'
                      }`}>
                    <span className="text-xs text-[#BDD0E2] w-6">S{player.seat_number}</span>
                    <span className="text-sm text-white flex-1 truncate">{player.player_name}</span>
                    {/* Tournament mode: show verification status + chips + confirmed bust-out */}
                    {tournamentMode ? (() => {
                      const rowPending = isTournamentSeatPending(player);
                      const rowIncoming = Boolean(player.incoming_move === true);
                      const rowAbsent = Boolean(player.absent_marked === true);
                      const rowEntryId = player.entry_id || player.id || '';
                      const rowSyncing = Boolean(rowEntryId && pendingSyncEntryIds.has(String(rowEntryId)));
                      const rowRunner = activeRunnerForPlayer(player);
                      const rowRunnerKind = String(rowRunner?.runner_type || rowRunner?.details?.runner_type || rowRunner?.request_type || '');
                      const rowRunnerPrefix = rowRunnerKind === 'addon_runner' ? 'Add-On ' : rowRunnerKind === 'rebuy_runner' ? 'Rebuy ' : '';
                      return (
                        <>
                          {rowRunner && (
                            <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                              {String(rowRunner.status || '').toLowerCase() === 'en_route' || String(rowRunner.status || '').toLowerCase() === 'acknowledged'
                                ? `${rowRunnerPrefix}Runner En Route`
                                : `${rowRunnerPrefix}Runner Requested`}
                            </span>
                          )}
                          {rowIncoming && (
                            <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-[#1054AE]/20 border border-[#1054AE] text-[#F2F7FF]">
                              {copy.incomingMove}
                            </span>
                          )}
                          {rowAbsent && (
                            <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444] text-[#FCA5A5]">
                              {copy.blindedOff}
                            </span>
                          )}
                          {(rowPending || rowIncoming || rowAbsent) && (
                            <>
                              {rowPending && !rowIncoming && !rowAbsent && (
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444] text-[#FCA5A5]">
                                  Pending Verify
                                </span>
                              )}
                              {rowSyncing ? (
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-lg bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                                  {copy.syncing}
                                </span>
                              ) : (
                                <SatinButton
                                  variant="primary"
                                  size="sm"
                                  disabled={isPreview || verifyingEntryId === rowEntryId}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    verifyTournamentPlayer(player);
                                  }}
                                  style={{ minHeight: 44, minWidth: 44 }}
                                  className="px-3 py-1 rounded-lg text-xs font-bold"
                                >
                                  {verifyingEntryId === rowEntryId ? '...' : copy.verify}
                                </SatinButton>
                              )}
                            </>
                          )}
                          {Number(player.current_chips) > 0 && (
                            <span className="text-xs font-mono text-[#BDD0E2]">{Number(player.current_chips) >= 1000 ? `${(Number(player.current_chips) / 1000).toFixed(1)}K` : Number(player.current_chips)}</span>
                          )}
                          {resolveSeatBountyValue(player) > 0 && (
                            <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF] whitespace-nowrap">
                              Bounty {formatTournamentCurrency(resolveSeatBountyValue(player), tournamentCurrency)}
                            </span>
                          )}
                          <button onClick={(e) => { e.stopPropagation(); setBountyPickerActive(false); setTournamentActionPlayer(player); }}
                            disabled={isPreview || isBusting}
                            style={{ minHeight: 44, minWidth: 44 }}
                            data-tone="danger" className="cmd-device-key px-3 py-1.5 rounded-lg text-white text-xs font-bold disabled:opacity-50 flex items-center gap-1">
                            {isBusting ? <Loader2 className="w-3 h-3 animate-spin" /> : <UserX className="w-3 h-3" />}
                            BUST
                          </button>
                        </>
                      );
                    })() : (
                      <>
                        {/* Cash mode: status badge + time countdown + 44px touch targets */}
                        {(player.session_status === 'paused' || player.session_status === 'meal_break') && (
                          <span className="text-xs px-2 py-0.5 rounded-full bg-[#1054AE]/15 text-[#F2F7FF] font-bold">
                            {player.session_status === 'meal_break' ? 'Meal' : 'Paused'}
                          </span>
                        )}
                        {player.membership_required === true && player.membership_tier && (
                          <span className="text-xs px-1.5 py-0.5 rounded-full"
                            style={{ backgroundColor: (TIER_COLORS[player.membership_tier] || '#BDD0E2') + '20', color: TIER_COLORS[player.membership_tier] }}>
                            {player.membership_tier?.toUpperCase()}
                          </span>
                        )}
                        {player.has_time_clock === true && <span data-urgent={cashClockUrgent(player, t)} className={`tt-cash-time text-sm font-mono font-bold w-16 text-right ${isExpired ? 'text-[#EF4444]' : isCritical ? 'text-[#EF4444]' : isLow ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                          {t === null || t === undefined ? '--:--' : isExpired ? 'OUT' : formatCountdown(t)}
                        </span>}
                        <SatinButton variant="primary" onClick={(e) => { e.stopPropagation(); setAddTimePlayer(player); }}
                          aria-label={`Manage ${player.player_name}`}
                          className="w-11 h-11 rounded-full flex items-center justify-center active:bg-[#1054AE]/30">
                          <Plus className="w-4 h-4 text-[#F2F7FF]" />
                        </SatinButton>
                        <SatinButton variant="danger" onClick={(e) => { e.stopPropagation(); removePlayer(player); }}
                          disabled={removingPlayer}
                          aria-label={`Remove ${player.player_name}`}
                          className="w-11 h-11 rounded-full flex items-center justify-center active:bg-[#EF4444]/30 disabled:opacity-50">
                          <UserX className="w-4 h-4 text-[#EF4444]" />
                        </SatinButton>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Bottom Actions */}
        <div className="bg-[#0A1829] border-t border-[#445E77] px-4 py-3 space-y-2 flex-shrink-0">

          {/* Table not assigned warning */}
          {(!table?.mode || table?.mode === 'inactive') && (
            <div className="p-3 bg-[#132A42]/50 border border-[#445E77] rounded-xl text-center mb-2">
              <Power className="w-6 h-6 text-[#93A9C0] mx-auto mb-1" />
              <p className="text-xs text-[#93A9C0]">Table Not Assigned, Ask Floor Manager To Assign Via Table Assignments</p>
            </div>
          )}

          {/* Compact Table House Rules Toggle Chips */}
          <div className="flex items-center gap-1.5 flex-wrap pb-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#9FB3C8] mr-1">
              Table House Rules:
            </span>
            {TABLE_HOUSE_RULE_CHIPS.map((rule) => {
              const active = Boolean(houseRules[rule.key]);
              return (
                <SatinButton variant={active ? 'primary' : 'secondary'}
                  key={rule.key}
                  type="button"
                  disabled={houseRuleSaving === rule.key}
                  onClick={() => toggleHouseRule(rule.key, rule.label)}
                  aria-pressed={active}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors ${
                    active
                      ? 'border-[#1054AE] text-[#F2F7FF]'
                      : 'border-[#2A4560] text-[#9FB3C8]'
                  }`}
                >
                  {rule.label}
                </SatinButton>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <SatinButton variant="primary" disabled={isPreview} onClick={async () => {
              if (isPreview) return;
              setHandCount(h => h + 1);
              try {
                const res = await createDealerFetch()('/api/commander/dealer/hand-count', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ table_number: parseInt(tableNumber, 10), action: 'increment' })
                });
                const json = await readJson(res);
                if (!res.ok || json?.success === false) {
                  setHandCount(h => Math.max(0, h - 1));
                  setToast({ type: 'error', text: apiMessage(json, 'Action Failed: Hand Count. Please Try Again.') });
                  return;
                }
                if (typeof json?.hands_dealt === 'number') setHandCount(json.hands_dealt);
              } catch (err) {
                console.warn('Hand count error:', err);
                setHandCount(h => Math.max(0, h - 1));
                setToast({ type: 'error', text: 'Action Failed: Hand Count. Please Try Again.' });
              }
            }} className="py-4 rounded-xl text-white text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#0A4AA8]"><Hash className="w-5 h-5" /> Hand +1</SatinButton>
            <button data-tablet-action="floor" onClick={requestFloor} disabled={isPreview || floorRequested}
              data-tone={floorRequested ? 'primary' : 'danger'} className={`cmd-device-key py-4 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 ${floorRequested ? 'animate-pulse' : ''}`}>
              <TabletActionIcon action="floor" state={requestIconState('floor_assistance')} /> {floorRequested ? 'Called' : 'Floor!'}
            </button>
          </div>

          {/* Table Captain Dealer Quick-Action Tray */}
          <div className="grid grid-cols-3 gap-2">
            <SatinButton data-tablet-action="chips" variant="secondary" onClick={() => sendQuickFloorCall('chip_fill')} disabled={quickCallBusy !== ''}
              className="px-1.5 py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1.5 active:bg-[#1B3753] disabled:opacity-50">
              <TabletActionIcon action="chips" state={requestIconState('chip_fill')} /> Chip Runner
            </SatinButton>
            <SatinButton data-tablet-action="food" variant="secondary" onClick={sendFoodDrinkRequest} disabled={quickCallBusy !== ''}
              className="px-1.5 py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1.5 active:bg-[#1B3753] disabled:opacity-50">
              <TabletActionIcon action="food" state={quickCallBusy === 'food' ? 'busy' : 'idle'} /> Food / Drink
            </SatinButton>
            <SatinButton data-tablet-action="high-hand" variant="primary" onClick={() => { setHhPlayerName(''); setHhDescription(''); setHighHandModal(true); }}
              className="px-1.5 py-3 rounded-xl border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1.5 active:bg-[#1B3753]">
              <TabletActionIcon action="high-hand" state={hhSubmitting ? 'busy' : highHandModal ? 'active' : 'idle'} /> High Hand
            </SatinButton>
          </div>

          <details>
            <summary className="cmd-device-key cursor-pointer rounded-xl py-3 text-center text-sm font-semibold">Table Requests</summary>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {['dealer_relief', 'request_player', 'empty_seat', 'table_break', 'game_change', 'player_departure'].map(reason => (
                <SatinButton key={reason} variant="secondary" className="py-3 text-sm"
                  disabled={isPreview || quickCallBusy !== ''} onClick={() => sendQuickFloorCall(reason)}>
                  {DEALER_REQUESTS[reason]}
                </SatinButton>
              ))}
            </div>
          </details>
          <div role="status" className="flex flex-wrap gap-2 text-sm empty:hidden">
            {dealerRequests.map(call => (
              <span key={call.id} className="rounded-lg border border-[#445E77] p-2">
                {DEALER_REQUESTS[call.reason]} · {OPEN_REQUESTS[call.status]}
              </span>
            ))}
          </div>

          {/* Cash game: Remove All when players exist */}
          {seatedPlayers.length > 0 && !tournamentMode && table?.mode === 'cash' && (
            <button onClick={() => setConfirmRemoveAll(true)}
              data-tone="danger" className="cmd-device-key w-full py-3 rounded-xl text-sm font-semibold flex items-center justify-center gap-2">
              <UserX className="w-4 h-4" /> Remove All Players
            </button>
          )}

          {/* Tournament: undo the last bust taken from this tablet */}
          {tournamentMode && lastBusted && (
            <SatinButton variant="secondary" onClick={() => restoreEntry(lastBusted.entry_id, lastBusted.player_name)} disabled={tdBusy !== ''}
              className="w-full py-3 rounded-xl border border-[#5A7590] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#1B3753] disabled:opacity-50">
              {tdBusy === 'restore' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />}
              Undo Bust, {lastBusted.player_name}
            </SatinButton>
          )}

          {/* Tournament: only closable once the last player is off the table */}
          {seatedPlayers.length === 0 && tournamentMode && (
            <SatinButton variant="secondary" onClick={closeTableAction} disabled={closingTable}
              className="w-full py-3 rounded-xl border border-[#5A7590] text-[#BDD0E2] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#1B3753] disabled:opacity-50">
              {closingTable ? <Loader2 className="w-4 h-4 animate-spin" /> : <Power className="w-4 h-4" />}
              {closingTable ? 'Closing...' : 'Close Table'}
            </SatinButton>
          )}

          {seatedPlayers.length === 0 && !tournamentMode && table?.mode === 'cash' && (
            <SatinButton variant="secondary" disabled={isPreview || closingTable}
              onClick={() => cashGameId ? setEndGameReview({ venue: effectiveVenueId, table_id: table.id, table_number: Number(tableNumber), game_id: cashGameId }) : closeTableAction()}
              className="w-full py-3 rounded-xl border border-[#5A7590] text-[#BDD0E2] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#1B3753] disabled:opacity-50">
              <Power className="w-4 h-4" /> {cashGameId ? 'End Game' : 'Close Table'}
            </SatinButton>
          )}
          {endGameReview && (
            <SatinDialog id="dealer-end-cash-game" open label="End Game" onDismiss={() => !closingTable && setEndGameReview(null)}
              sheetClassName="w-full max-w-sm rounded-xl p-5 space-y-4">
              <h2 className="text-xl font-bold">End Game At Table {endGameReview.table_number}?</h2>
              <p>If This Is The Last Table For This Game And Stakes, Its Waiting List Will Close And Waiting Players Will Be Removed.</p>
              <div className="flex gap-2">
                <SatinButton variant="secondary" disabled={closingTable} onClick={() => setEndGameReview(null)}>Cancel</SatinButton>
                <SatinButton variant="primary" disabled={closingTable} onClick={endCashGame}>{closingTable ? 'Ending…' : 'End Game'}</SatinButton>
              </div>
            </SatinDialog>
          )}

          <div className="flex gap-2">
            <SatinButton variant="secondary" disabled={isPreview} onClick={async () => {
              if (isPreview) return;
              try {
                const res = await createDealerFetch()('/api/commander/dealer/hand-count', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ table_number: parseInt(tableNumber, 10), action: 'reset' })
                });
                const json = await readJson(res);
                if (!res.ok || json?.success === false) {
                  setToast({ type: 'error', text: apiMessage(json, 'Action Failed: Hand Reset. Please Try Again.') });
                  return;
                }
                setHandCount(0);
              } catch (err) { console.warn('Hand reset error:', err); setToast({ type: 'error', text: 'Action Failed: Hand Reset. Please Try Again.' }); }
            }} className="flex-1 py-2.5 rounded-lg text-[#BDD0E2] text-xs font-medium flex items-center justify-center gap-1 active:bg-[#1B3753]"><RotateCcw className="w-3.5 h-3.5" /> Reset</SatinButton>
            {!tournamentMode && displayPlayers.some((player) => player.has_time_clock === true) && (
            <SatinButton data-tablet-action="time-collect" variant="secondary" onClick={() => sendQuickFloorCall('time_collection')} disabled={quickCallBusy !== ''}
              className="flex-1 py-2.5 rounded-lg text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1 active:bg-[#1B3753] disabled:opacity-50">
              <TabletActionIcon action="time-collect" state={requestIconState('time_collection')} /> Time Collect
            </SatinButton>
            )}
            <SatinButton variant="secondary" onClick={handleExitDealer} className="flex-1 py-2.5 rounded-lg text-[#BDD0E2] text-xs font-medium active:bg-[#1B3753]">Exit</SatinButton>
          </div>
        </div>

        {/* LIVE TABLE-TABLET SHOT CLOCK + PER-SEAT TIME BANK OVERLAY */}
        {tournamentMode && effectiveDealerShotClockEnabled && dealerShotClockSec !== null && (() => {
          const secs = dealerShotClockSec;
          const scDuration = dealerShotClockCfg.seconds || 30;
          const tbSeconds = dealerShotClockCfg.time_bank_seconds || 30;
          const isUrgent = dealerClock.phase !== 'paused' && secs <= 10;
          const isExpired = secs <= 0;
          const activeSeats = [...displayPlayers]
            .filter((pl) => pl && pl.status !== 'eliminated')
            .sort((a, b) => (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0));

          if (dealerShotClockCollapsed) {
            return (
              <SatinButton
                variant={isUrgent ? 'danger' : 'primary'}
                type="button"
                onClick={() => setDealerShotClockCollapsed(false)}
                data-testid="dealer-shot-clock-pill"
                className="fixed top-14 right-4 z-[9998] px-4 py-2.5 rounded-2xl border-2 font-mono font-black text-xl shadow-2xl flex items-center gap-2"
              >
                <Timer className="w-5 h-5" aria-hidden="true" />
                <span>{secs}s</span>
              </SatinButton>
            );
          }

          return (
            <SatinDialog
              id="dealer-shot-clock"
              open={true}
              onDismiss={() => setDealerShotClockCollapsed(true)}
              labelledBy="dealer-shot-clock-title"
              className="tt-premium-clock"
              sheetClassName="tt-decision w-full max-w-2xl max-h-[92vh] overflow-y-auto p-5 flex flex-col items-center justify-center"
            >
              <div className="text-center mb-3">
                <p id="dealer-shot-clock-title" className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#9FB3C8]">
                  Table {tableNumber} Action Clock
                </p>
                <p className="text-xl font-black uppercase tracking-widest text-white mt-0.5">
                  {isExpired ? "Time's Up" : 'Shot Clock'}
                </p>
              </div>
              <TabletClockDial seconds={secs} duration={dealerClock.totalSeconds} paused={dealerClock.phase === 'paused'} label="Shot Clock" />

              <div className="mt-4 flex items-center justify-center gap-3 flex-wrap">
                {secs > 0 && <SatinButton variant="secondary" size="md" onClick={dealerClock.phase === 'paused' ? dealerClock.resume : dealerClock.pause}>{dealerClock.phase === 'paused' ? 'Resume' : 'Pause'}</SatinButton>}
                <SatinButton
                  variant="secondary"
                  size="md"
                  style={{ minHeight: 44 }}
                  onClick={() => setDealerShotClockCollapsed(true)}
                >
                  Minimize
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="md"
                  style={{ minHeight: 44 }}
                  onClick={() => startDealerShotClock(scDuration)}
                >
                  Next Player ({scDuration}s)
                </SatinButton>
                <SatinButton
                  variant="danger"
                  size="md"
                  style={{ minHeight: 44 }}
                  onClick={stopDealerShotClock}
                >
                  Stop
                </SatinButton>
              </div>

              {effectiveDealerTimeBankChips > 0 && (
                <div className="mt-5 w-full max-w-xl bg-[#0D192E] border border-[#445E77] rounded-2xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-[#F2F7FF]">
                      Per-Seat Time Bank (+{tbSeconds}s Per Chip){dealerGlobalTimeBankBonus > 0 ? ` · +${dealerGlobalTimeBankBonus} TD Refill` : ''}
                    </span>
                    <span className="text-[11px] font-semibold text-[#A9BDD1]">
                      Tap Seat To Spend 1 Time-Bank Chip
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {(activeSeats.length > 0
                      ? activeSeats
                      : Array.from({ length: maxSeats }, (_, idx) => ({ seat_number: idx + 1, player_name: `Seat ${idx + 1}` }))
                    ).map((seatPl) => {
                      const sNum = Number(seatPl.seat_number);
                      const rem = getDealerSeatTimeBanksLeft(sNum);
                      const liveBounty = resolveSeatBountyValue(seatPl);
                      const isActiveSeat = dealerActiveTimeBankSeat === sNum;
                      return (
                        <SatinButton
                          key={sNum}
                          variant={isActiveSeat ? 'primary' : 'secondary'}
                          size="sm"
                          disabled={rem <= 0}
                          onClick={() => spendDealerSeatTimeBank(sNum, seatPl.player_name)}
                          style={{ minHeight: 54 }}
                          className="flex flex-col items-start justify-center px-3 py-1.5 text-left disabled:opacity-45"
                        >
                          <div className="w-full flex items-center justify-between gap-1">
                            <span className="text-xs font-extrabold text-white">S{sNum}</span>
                            <span className={`text-[11px] font-extrabold ${rem > 0 ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                              +{tbSeconds}s ({rem}×)
                            </span>
                          </div>
                          <span className="text-[11px] text-[#A9BDD1] truncate w-full">
                            {seatPl.player_name || `Seat ${sNum}`}
                          </span>
                          {liveBounty > 0 && (
                            <span className="text-[10px] font-bold text-[#F2F7FF]">
                              Bounty {formatTournamentCurrency(liveBounty, tournamentCurrency)}
                            </span>
                          )}
                        </SatinButton>
                      );
                    })}
                  </div>
                </div>
              )}
            </SatinDialog>
          );
        })()}

        {/* TDA #24 COLOR-UP RACE-OFF DRAWER */}
        {tournamentMode && colorUpRaceOffOpen && isToolOn(tabletToolSwitches, 'color_up_raceoff') && (() => {
          const activeSeats = [...displayPlayers]
            .filter((pl) => pl && pl.status !== 'eliminated')
            .sort((a, b) => (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0));
          const rosterSeats = activeSeats.length > 0
            ? activeSeats
            : Array.from({ length: maxSeats }, (_, idx) => ({ seat_number: idx + 1, player_name: `Seat ${idx + 1}` }));
          const seatPayloads = rosterSeats.map((pl) => {
            const sNum = Number(pl.seat_number);
            const entry = raceOffInputs[sNum] || { count: 0, hasLarger: true };
            return {
              seat_number: sNum,
              player_name: pl.player_name || `Seat ${sNum}`,
              small_chips_count: Math.max(0, Number(entry.count) || 0),
              has_larger_chips: entry.hasLarger !== false,
            };
          });
          const raceResult = computeColorUpRaceOff(seatPayloads, {
            fromDenom: raceOffFromDenom,
            toDenom: raceOffToDenom,
          });
          const updateSeatRace = (seatNum, patch) => {
            setRaceOffInputs((prev) => {
              const cur = prev[seatNum] || { count: 0, hasLarger: true };
              return { ...prev, [seatNum]: { ...cur, ...patch } };
            });
          };
          return (
            <SatinDialog
              id="dealer-color-up-raceoff"
              open={colorUpRaceOffOpen}
              onDismiss={() => setColorUpRaceOffOpen(false)}
              label="TDA #24 Color-Up Race-Off"
              sheetClassName="w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 bg-[#0A1829] border border-[#445E77] rounded-2xl space-y-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-extrabold text-[#F2F7FF]">
                    TDA #24 Color-Up Race-Off · Table {tableNumber}
                  </h2>
                  <p className="text-xs text-[#A9BDD1]">
                    Enter Odd Small Chips Per Seat. TDA Rule #24 Protects Any Short Stack With No Larger Chips From Elimination.
                  </p>
                </div>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  aria-label="Close Color-Up Race-Off"
                  onClick={() => setColorUpRaceOffOpen(false)}
                  style={{ minHeight: 40, minWidth: 40 }}
                >
                  <X className="w-5 h-5" aria-hidden="true" />
                </SatinButton>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {[
                  { from: 25, to: 100, label: '25 → 100' },
                  { from: 100, to: 500, label: '100 → 500' },
                  { from: 500, to: 1000, label: '500 → 1K' },
                  { from: 1000, to: 5000, label: '1K → 5K' },
                ].map((preset) => {
                  const selected = raceOffFromDenom === preset.from && raceOffToDenom === preset.to;
                  return (
                    <SatinButton
                      key={preset.label}
                      variant={selected ? 'primary' : 'secondary'}
                      size="sm"
                      pressed={selected}
                      onClick={() => {
                        setRaceOffFromDenom(preset.from);
                        setRaceOffToDenom(preset.to);
                      }}
                      style={{ minHeight: 38 }}
                      className="px-3 text-xs font-extrabold"
                    >
                      {preset.label}
                    </SatinButton>
                  );
                })}
                <SatinButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setRaceOffInputs({})}
                  style={{ minHeight: 38 }}
                  className="ml-auto px-3 text-xs font-bold"
                >
                  Reset Counts
                </SatinButton>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5 text-center">
                  <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">Total New ({raceResult.toDenom})</p>
                  <p className="text-xl font-black text-[#F2F7FF] tabular-nums">{raceResult.totalNewChipsToIssue}</p>
                </div>
                <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5 text-center">
                  <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">Guaranteed</p>
                  <p className="text-xl font-black text-[#F2F7FF] tabular-nums">{raceResult.totalGuaranteedNew}</p>
                </div>
                <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5 text-center">
                  <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">Race-Off Pool</p>
                  <p className="text-xl font-black text-[#F2F7FF] tabular-nums">{raceResult.raceOffPoolChips}</p>
                </div>
                <div className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] p-2.5 text-center">
                  <p className="text-[10px] uppercase tracking-wider text-[#A9BDD1] font-bold">High Cards</p>
                  <p className="text-xl font-black text-[#F2F7FF] tabular-nums">{raceResult.totalOddCards}</p>
                </div>
              </div>

              <div className="space-y-2">
                {raceResult.seats.map((row) => {
                  const sNum = Number(row.seat_number);
                  const cur = raceOffInputs[sNum] || { count: 0, hasLarger: true };
                  return (
                    <div
                      key={sNum}
                      className="rounded-xl bg-[#0D192E] border border-[#1E3A5F] px-3 py-2 flex items-center justify-between gap-2 flex-wrap"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-[#F2F7FF] truncate">
                          S{sNum} · {row.player_name}
                        </p>
                        <div className="flex items-center gap-2 flex-wrap mt-0.5 text-[11px] font-bold">
                          <span className="text-[#A9BDD1]">
                            Guaranteed: <strong className="text-[#F2F7FF]">{row.guaranteed_new_chips}</strong>
                          </span>
                          {row.protected_by_tda_24 ? (
                            <span className="px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                              TDA #24 Min-1 Protected
                            </span>
                          ) : row.race_off_cards > 0 ? (
                            <span className="px-2 py-0.5 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                              Deal {row.race_off_cards} Race Card{row.race_off_cards === 1 ? '' : 's'}
                            </span>
                          ) : (
                            <span className="text-[#A9BDD1]">No Race Cards</span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          aria-label={`Decrease Seat ${sNum} Small Chips`}
                          onClick={() => updateSeatRace(sNum, { count: Math.max(0, (Number(cur.count) || 0) - 1) })}
                          style={{ minHeight: 36, minWidth: 36 }}
                        >
                          -
                        </SatinButton>
                        <input
                          type="number"
                          min="0"
                          aria-label={`Seat ${sNum} ${raceOffFromDenom} Chips Count`}
                          value={cur.count}
                          onChange={(e) => updateSeatRace(sNum, { count: Math.max(0, parseInt(e.target.value, 10) || 0) })}
                          className="w-16 text-center min-h-[36px] rounded-lg bg-[#0A1829] border border-[#445E77] text-sm font-bold text-[#F2F7FF] tabular-nums"
                        />
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          aria-label={`Increase Seat ${sNum} Small Chips`}
                          onClick={() => updateSeatRace(sNum, { count: (Number(cur.count) || 0) + 1 })}
                          style={{ minHeight: 36, minWidth: 36 }}
                        >
                          +
                        </SatinButton>
                        <SatinButton
                          variant={cur.hasLarger === false ? 'primary' : 'ghost'}
                          size="sm"
                          pressed={cur.hasLarger === false}
                          onClick={() => updateSeatRace(sNum, { hasLarger: cur.hasLarger === false })}
                          style={{ minHeight: 36 }}
                          className="px-2 text-[10px] font-extrabold"
                          title="Toggle When Player Has No Larger Denomination Chips (TDA #24 Protection)"
                        >
                          {cur.hasLarger === false ? 'No Larger' : 'Has Larger'}
                        </SatinButton>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="flex justify-end">
                <SatinButton
                  variant="primary"
                  size="md"
                  onClick={() => setColorUpRaceOffOpen(false)}
                  style={{ minHeight: 44 }}
                >
                  Done
                </SatinButton>
              </div>
            </SatinDialog>
          );
        })()}

        {/* WAVE 6: INTERACTIVE CHIP-RACE & COLOR-UP WIZARD */}
        {tournamentMode && chipRaceWizardOpen && (
          <ChipRaceWizardDialog
            open={chipRaceWizardOpen}
            onClose={() => setChipRaceWizardOpen(false)}
            tournamentId={tournamentMode.tournament_id}
            tableNumber={Number(tableNumber)}
            seats={displayPlayers}
            fetchFn={createDealerFetch()}
            broadcastChange={broadcastChange}
            setToast={setToast}
            disabled={isPreview}
          />
        )}

        {/* WAVE 4: BAG-AND-TAG PHOTO PROOF & DUAL-PIN SIGN-OFF DIALOG */}
        {tournamentMode && bagPhotoProofOpen && (
          <SatinDialog
            id="dealer-bag-photo-proof"
            open={bagPhotoProofOpen}
            onDismiss={() => !bagProofSubmitting && setBagPhotoProofOpen(false)}
            label="Bag-And-Tag Photo Proof And Dual-PIN Sign-Off"
            sheetClassName="w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 bg-[#0A1829] border border-[#445E77] rounded-2xl space-y-4"
          >
            <form
              className="space-y-3.5"
              onSubmit={async (e) => {
                e.preventDefault();
                if (isPreview || !tournamentMode?.tournament_id || bagProofSubmitting) return;
                if (!bagProofDealerBadge.trim()) {
                  setToast({ type: 'error', text: 'Dealer Badge Or Staff Code Is Required.' });
                  return;
                }
                if (!/^\d{4}$/.test(bagProofPlayerPin.trim())) {
                  setToast({ type: 'error', text: 'Player 4-Digit Confirmation PIN Is Required.' });
                  return;
                }
                const activeEntryIds = displayPlayers
                  .filter((pl) => pl && pl.status !== 'eliminated')
                  .map((pl) => pl.entry_id || pl.id)
                  .filter((idVal) => typeof idVal === 'string' && idVal.trim().length > 0);
                const targetIds = bagProofEntryId ? [bagProofEntryId] : activeEntryIds;
                const cleanedPhotoRef = bagProofPhotoRef.trim();
                const isDataUrl = cleanedPhotoRef.startsWith('data:image/');
                setBagProofSubmitting(true);
                try {
                  const res = await createDealerFetch()(
                    `/api/commander/tournaments/${encodeURIComponent(tournamentMode.tournament_id)}/bag-and-tag`,
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        ...(targetIds.length > 0 ? { entry_ids: targetIds } : {}),
                        table_number: Number(tableNumber),
                        bag_seal_number: bagProofSeal.trim() || undefined,
                        verified_chips: bagProofChips ? Number(bagProofChips) : undefined,
                        bag_photo_ref: cleanedPhotoRef || undefined,
                        photo_proof_ref: cleanedPhotoRef || undefined,
                        ...(isDataUrl ? { bag_photo_data_url: cleanedPhotoRef } : {}),
                        dealer_verified_by: bagProofDealerBadge.trim(),
                        dealer_badge: bagProofDealerBadge.trim(),
                        player_confirmed: true,
                        player_pin_confirm: bagProofPlayerPin.trim(),
                        dual_pin_verified: true,
                      }),
                    }
                  );
                  const json = await readJson(res);
                  if (res.ok && json?.success !== false) {
                    broadcastChange('tournaments');
                    setBagPhotoProofOpen(false);
                    setBagProofPlayerPin('');
                    setToast({
                      type: 'success',
                      text: `Bag-And-Tag Photo Proof & Dual-PIN Recorded For Table ${tableNumber}.`,
                    });
                    fetchTable();
                  } else {
                    setToast({ type: 'error', text: apiMessage(json, 'Could Not Record Bag-And-Tag Sign-Off.') });
                  }
                } catch {
                  setToast({ type: 'error', text: 'Network Error Recording Bag-And-Tag Proof.' });
                } finally {
                  setBagProofSubmitting(false);
                }
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-extrabold text-[#F2F7FF]">
                    Bag-And-Tag Photo Proof &amp; Dual-PIN · Table {tableNumber}
                  </h2>
                  <p className="text-xs text-[#A9BDD1]">
                    Attach Seal Photo Reference, Verify Chip Count, And Confirm With Dealer Badge + Player 4-Digit PIN.
                  </p>
                </div>
                <SatinButton
                  variant="ghost"
                  size="sm"
                  type="button"
                  aria-label="Close Bag Photo Proof"
                  onClick={() => setBagPhotoProofOpen(false)}
                  style={{ minHeight: 40, minWidth: 40 }}
                >
                  <X className="w-5 h-5" aria-hidden="true" />
                </SatinButton>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Seated Player</label>
                <select
                  value={bagProofEntryId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setBagProofEntryId(nextId);
                    const found = displayPlayers.find((pl) => String(pl?.entry_id || pl?.id) === nextId);
                    if (found?.current_chips) setBagProofChips(String(found.current_chips));
                  }}
                  className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-bold text-[#F2F7FF]"
                >
                  <option value="">All Active Table Seats</option>
                  {displayPlayers
                    .filter((pl) => pl && pl.status !== 'eliminated' && (pl.entry_id || pl.id))
                    .map((pl) => (
                      <option key={pl.entry_id || pl.id} value={String(pl.entry_id || pl.id)}>
                        S{pl.seat_number} · {pl.player_name || 'Player'} ({Number(pl.current_chips || 0).toLocaleString()} Chips)
                      </option>
                    ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Bag Seal / Tag #</label>
                  <input
                    type="text"
                    value={bagProofSeal}
                    onChange={(e) => setBagProofSeal(e.target.value)}
                    placeholder="SEAL-104"
                    className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-[#F2F7FF]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Verified Bagged Chips</label>
                  <input
                    type="number"
                    min="0"
                    value={bagProofChips}
                    onChange={(e) => setBagProofChips(e.target.value)}
                    placeholder="145000"
                    className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-mono text-[#F2F7FF]"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-[#A9BDD1]">
                  Compact Bag Photo Reference (Tablet Camera Or Seal Ref)
                </label>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const proof = await readCompactDealerBagPhotoProof(file, tableNumber);
                    setBagProofPhotoRef(proof);
                  }}
                  className="block w-full text-xs text-[#A9BDD1]"
                />
                <input
                  type="text"
                  value={bagProofPhotoRef}
                  onChange={(e) => setBagProofPhotoRef(e.target.value)}
                  placeholder={`BAGPHOTO-T${tableNumber}-SEAL`}
                  className="w-full min-h-[40px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-xs font-mono text-[#F2F7FF]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Dealer Badge / Staff Code</label>
                  <input
                    type="text"
                    value={bagProofDealerBadge}
                    onChange={(e) => setBagProofDealerBadge(e.target.value)}
                    placeholder="DLR-204"
                    className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm text-[#F2F7FF]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#A9BDD1] mb-1">Player 4-Digit Confirmation</label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    value={bagProofPlayerPin}
                    onChange={(e) => setBagProofPlayerPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="4 Digits"
                    className="w-full min-h-[42px] rounded-xl bg-[#0D192E] border border-[#445E77] px-3 text-sm font-mono text-[#F2F7FF]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <SatinButton
                  variant="secondary"
                  size="md"
                  type="button"
                  disabled={bagProofSubmitting}
                  onClick={() => setBagPhotoProofOpen(false)}
                  style={{ minHeight: 44 }}
                >
                  Cancel
                </SatinButton>
                <SatinButton
                  variant="primary"
                  size="md"
                  type="submit"
                  disabled={bagProofSubmitting}
                  data-testid="dealer-bag-photo-submit-btn"
                  style={{ minHeight: 44 }}
                >
                  {bagProofSubmitting ? 'Recording...' : 'Confirm Bag & Sign-Off'}
                </SatinButton>
              </div>
            </form>
          </SatinDialog>
        )}

        {/* ===== REMOVE ALL CONFIRMATION ===== */}
        {confirmRemoveAll && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center px-4" onClick={() => setConfirmRemoveAll(false)}>
            <div className="bg-[#0A1829] rounded-2xl w-full max-w-sm p-6 text-center" onClick={e => e.stopPropagation()}>
              <div className="w-16 h-16 rounded-full bg-[#EF4444]/10 flex items-center justify-center mx-auto mb-4">
                <UserX className="w-8 h-8 text-[#EF4444]" />
              </div>
              <h3 className="text-xl font-bold text-white mb-2">Remove All Players?</h3>
              <p className="text-sm text-[#BDD0E2] mb-6">
                This Will End Sessions For All {seatedPlayers.length} Player{seatedPlayers.length !== 1 ? 's' : ''} At Table {tableNumber}. Their Time Will Stop Counting Down.
              </p>
              <div className="flex gap-3">
                <SatinButton variant="secondary" onClick={() => setConfirmRemoveAll(false)}
                  className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-semibold active:bg-[#1B3753]">Cancel</SatinButton>
                <button onClick={removeAllPlayers} disabled={removingAll}
                  data-tone="danger" className="cmd-device-key flex-1 py-3 rounded-xl text-white font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
                  {removingAll ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserX className="w-4 h-4" />}
                  {removingAll ? 'Removing...' : 'Remove All'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* QR SCANNER MODAL */}
        {scannerOpen && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/80 flex items-end justify-center" onClick={closeScanner}>
            <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] px-4 py-3 flex items-center justify-between z-10">
                <div>
                  <h3 className="text-lg font-bold text-white">
                    {dealerScanMode
                      ? 'Scan Dealer, Push In'
                      : tournamentPlayerScanMode
                        ? `Scan Player QR - Register, Seat & Verify (Seat ${targetSeat})`
                        : `Scan Player, Seat ${targetSeat}`}
                  </h3>
                  <p className="text-xs text-[#BDD0E2]">
                    {dealerScanMode
                      ? 'Scan Employee QR Code'
                      : tournamentPlayerScanMode
                        ? TOURNAMENT_SCAN_HINT
                        : CASH_SCAN_HINT}
                  </p>
                </div>
                <button onClick={closeScanner} aria-label="Close Scanner" style={{ minWidth: 44, minHeight: 44 }} className="p-2 rounded-lg flex items-center justify-center active:bg-[#132A42]"><X className="w-5 h-5 text-[#BDD0E2]" /></button>
              </div>
              <div className="p-4 space-y-4">
                {scanError && <div className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl flex items-center gap-2"><AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" /><p className="text-sm text-[#EF4444]">{scanError}</p></div>}
                {scanLoading && <div className="text-center py-8"><Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin mx-auto mb-2" /><p className="text-sm text-[#BDD0E2]">Checking Player...</p></div>}
                {scannedMember && !scanLoading && (
                  <div className="space-y-3">
                    <div className="bg-[#040D18] rounded-xl p-4">
                      <div className="flex items-center gap-3 mb-3">
                        <div className="w-12 h-12 rounded-full bg-[#132A42] flex items-center justify-center"><User className="w-6 h-6 text-[#BDD0E2]" /></div>
                        <div className="flex-1">
                          <h4 className="text-lg font-bold text-white">{scannedMember.member?.first_name} {scannedMember.member?.last_name}</h4>
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-mono text-[#F2F7FF]">{scannedMember.member?.member_number}</span>
                            {scannedMember.membership_required === true && scannedMember.member?.membership_tier && (
                              <span className="text-xs px-2 py-0.5 rounded-full font-medium"
                                style={{ backgroundColor: (TIER_COLORS[scannedMember.member.membership_tier] || '#BDD0E2') + '20', color: TIER_COLORS[scannedMember.member.membership_tier] }}>
                                {scannedMember.member.membership_tier?.toUpperCase()}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {scannedMember.membership_required === true && <div className={`p-3 rounded-xl flex items-center gap-2 ${scannedMember.membership_active ? 'bg-[#1054AE]/10' : 'bg-[#EF4444]/10'}`}>
                          <Shield className={`w-5 h-5 ${scannedMember.membership_active ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`} />
                          <div><p className={`text-sm font-bold ${scannedMember.membership_active ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>{scannedMember.membership_active ? 'ACTIVE' : 'INACTIVE'}</p><p className="text-[10px] text-[#BDD0E2]">Membership</p></div>
                        </div>}
                        {scannedMember.has_time_clock === true && <div className={`p-3 rounded-xl flex items-center gap-2 ${(scannedMember.time_balance_minutes || 0) > 0 ? 'bg-[#1054AE]/10' : 'bg-[#EF4444]/10'}`}>
                          <Timer className={`w-5 h-5 ${(scannedMember.time_balance_minutes || 0) > 0 ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`} />
                          <div><p className={`text-sm font-bold ${(scannedMember.time_balance_minutes || 0) > 0 ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>{scannedMember.time_balance_minutes || 0} MIN</p><p className="text-[10px] text-[#BDD0E2]">Time Balance</p></div>
                        </div>}
                      </div>
                    </div>
                    {scannedMember.membership_required === true && !scannedMember.membership_active ? (
                      <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl p-4 text-center">
                        <p className="text-[#EF4444] font-medium">Membership Not Active</p>
                        <p className="text-xs text-[#BDD0E2] mt-1">Player Needs To Renew At The Front Desk</p>
                      </div>
                    ) : scannedMember.has_time_clock === true && (scannedMember.time_balance_minutes || 0) <= 0 ? (
                      <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-4 text-center">
                        <p className="text-[#F2F7FF] font-medium">No Time On Card</p>
                        <p className="text-xs text-[#BDD0E2] mt-1">Player Needs To Add Time At The Front Desk</p>
                      </div>
                    ) : (
                      <>
                        {scannedMember.already_seated && (
                          <div className="bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-xl p-3 flex items-center gap-2">
                            <AlertTriangle className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                            <div>
                              <p className="text-sm text-[#F2F7FF] font-medium">Already Seated</p>
                              <p className="text-xs text-[#BDD0E2]">Currently At Table {scannedMember.already_seated.table_number} Seat {scannedMember.already_seated.seat_number}</p>
                            </div>
                          </div>
                        )}
                        <SatinButton variant="primary" onClick={seatPlayer} disabled={isPreview} className="w-full py-4 rounded-xl text-white text-lg font-semibold flex items-center justify-center gap-2 active:bg-[#22558D]">
                          <CheckCircle2 className="w-5 h-5" /> {scannedMember.has_time_clock === true ? `Seat At S${targetSeat}, ${scannedMember.time_balance_minutes} Min` : `Seat At S${targetSeat}`}
                        </SatinButton>
                      </>
                    )}
                    <button onClick={() => { setScannedMember(null); startCamera(); }} style={{ minHeight: 44 }} className="w-full py-2 text-[#F2F7FF] text-sm font-medium">Scan Different Player</button>
                  </div>
                )}
                {!scannedMember && !scanLoading && (
                  <>
                    {scanning ? (
                      <div className="space-y-3">
                        <div className="relative rounded-xl overflow-hidden bg-black" data-camera-scanner="true">
                          <video ref={videoRef} autoPlay playsInline muted className="w-full aspect-[4/3]" />
                          <div className="absolute inset-0 flex items-center justify-center pointer-events-none"><div className="w-48 h-48 border-2 border-[#1054AE] rounded-xl animate-pulse" /></div>
                        </div>
                        <p className="text-center text-sm text-[#BDD0E2]">Hold QR Code In View</p>
                        <div className="grid grid-cols-2 gap-2">
                          <SatinButton
                            variant="secondary"
                            onClick={() => {
                              const next = cameraFacingMode === 'user' ? 'environment' : 'user';
                              setCameraFacingMode(next);
                              setPreferredTabletCameraFacing(next);
                              startCamera(next);
                            }}
                            className="w-full py-2.5 text-[#F2F7FF] rounded-lg text-sm font-medium active:bg-[#1B3753]"
                          >
                            Flip Camera
                          </SatinButton>
                          <SatinButton variant="secondary" onClick={stopCamera} className="w-full py-2.5 text-[#BDD0E2] rounded-lg text-sm font-medium active:bg-[#1B3753]">Stop Camera</SatinButton>
                        </div>
                      </div>
                    ) : (
                      <button onClick={() => startCamera()} className="w-full py-10 border-2 border-dashed border-[#445E77] rounded-xl flex flex-col items-center gap-3 active:border-[#1054AE]">
                        <Camera className="w-10 h-10 text-[#BDD0E2]" />
                        <span className="text-sm font-medium text-[#F2F7FF]">{cameraFailed ? 'Try Camera Again' : 'Open Camera To Scan'}</span>
                      </button>
                    )}
                    {nfcSupported && (
                      nfcListening ? (
                        <SatinButton variant="primary"
                          type="button"
                          onClick={stopNfc}
                          className="w-full py-3.5 rounded-xl border border-[#1054AE]/50 text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 animate-pulse"
                        >
                          <Nfc className="w-5 h-5" /> Hold NFC Card Near Reader (Tap To Cancel)
                        </SatinButton>
                      ) : (
                        <SatinButton variant="primary"
                          type="button"
                          onClick={startNfcTap}
                          className="w-full py-3.5 rounded-xl border border-[#1054AE]/40 text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#1B3753]"
                        >
                          <Nfc className="w-5 h-5 text-[#F2F7FF]" /> Tap NFC Card
                        </SatinButton>
                      )
                    )}
                    <div className="border-t border-[#445E77] pt-4">
                      <p className="text-xs text-[#BDD0E2] mb-2">Or Enter Code / RFID Card:</p>
                      <div className="flex gap-2">
                        <input ref={scanCodeInputRef} type="text" aria-label="Card, Member Number Or QR Code" autoComplete="off" value={manualCode} onChange={e => setManualCode(e.target.value)} placeholder={dealerScanMode ? "Employee QR Or RFID Card" : "CMD-1996-abc12345 Or RFID"}
                          className="flex-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              submitScannedPayload((e.currentTarget?.value ?? manualCode).trim());
                            }
                          }} />
                        <SatinButton variant="primary" onClick={() => submitScannedPayload(manualCode)} className="px-4 py-2.5 text-white rounded-lg text-sm font-medium active:bg-[#0A4AA8]">
                          {dealerScanMode ? 'Scan In' : tournamentPlayerScanMode ? 'Register & Seat' : 'Look Up'}
                        </SatinButton>
                      </div>
                    </div>
                    {tournamentMode && tournamentPlayerScanMode && targetSeat && (
                      <SatinButton variant="secondary"
                        onClick={() => { const seat = targetSeat; closeScanner(); setEmptySeatAction(seat); }}
                        className="w-full py-3 rounded-xl text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2">
                        <ArrowRightLeft className="w-4 h-4" /> Seat An Alternate Or Move A Player Here
                      </SatinButton>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* CASH SEAT ACTION & ADD TIME MODAL */}
        {addTimePlayer && (() => {
          const currentSitting = displayPlayers.find((player) => sameCashSitting(player, addTimePlayer))
            || seatedPlayers.find((player) => sameCashSitting(player, addTimePlayer));
          const livePlayer = currentSitting || addTimePlayer;
          const pStatus = livePlayer.session_status || livePlayer.status || 'active';
          const isPaused = pStatus === 'paused' || pStatus === 'meal_break';
          const busy = !currentSitting || addingTime || removingPlayer || cashActionBusy !== '';
          const rawCardBank = livePlayer.member_time_balance_minutes ?? livePlayer.time_balance_minutes ?? addTimePlayer.member_time_balance_minutes ?? addTimePlayer.time_balance_minutes;
          const cardBankMinutes = typeof rawCardBank === 'number' && Number.isFinite(rawCardBank)
            ? Math.max(0, Math.round(rawCardBank))
            : null;
          return (
            <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/75 flex items-end justify-center" onClick={() => setAddTimePlayer(null)}>
              <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-4 max-h-[88vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-lg font-bold text-white">S{livePlayer.seat_number} · {livePlayer.player_name}</h3>
                    <p className="text-sm text-[#BDD0E2]">
                      {livePlayer.has_time_clock !== true
                        ? <span className="font-semibold text-white">Seated · No Time Clock</span>
                        : <>Time: <span className="tt-cash-time font-mono font-bold text-white" data-urgent={cashClockUrgent(livePlayer, livePlayer.time_remaining, pStatus)}>{formatCountdown(livePlayer.time_remaining)}</span></>}
                      {isPaused ? <span className="ml-2 text-xs font-bold text-[#F2F7FF] uppercase">{pStatus === 'meal_break' ? 'Meal Break' : 'Paused'}</span> : null}
                      {(livePlayer.missed_blinds || 0) > 0 ? <span className="ml-2 text-xs font-bold text-[#EF4444]">MB {livePlayer.missed_blinds}</span> : null}
                    </p>
                    {livePlayer.has_time_clock === true && cardBankMinutes !== null && (
                      <p className="text-xs text-[#BDD0E2] mt-0.5">
                        Card Bank: <span className="font-mono font-bold text-[#F2F7FF]">{Math.floor(cardBankMinutes / 60)}h {cardBankMinutes % 60}m</span>
                      </p>
                    )}
                  </div>
                  <SatinButton variant="secondary" onClick={() => setAddTimePlayer(null)} aria-label="Close" style={{ minWidth: 44, minHeight: 44 }} className="p-2 rounded-lg text-[#BDD0E2]">
                    <X className="w-5 h-5" />
                  </SatinButton>
                </div>

                <CashChipCountEditor player={livePlayer} disabled={busy || isPreview} onSave={(chipCount) => updateCashChipCount(livePlayer, chipCount)} onSaved={(saved) => setAddTimePlayer((current) => current ? { ...current, current_chips: saved.current_chips } : current)} />

                {/* Cash-Game Seat Lifecycle Controls. Untimed (desk-seated) players
                    keep their away state and missed blinds on the seat row. */}
                {(
                <div className="grid grid-cols-2 gap-2">
                  {isPaused ? (
                    <button onClick={() => handleCashSessionAction(addTimePlayer, 'resume')} disabled={busy}
                      className="cmd-device-key py-3 rounded-xl text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50">
                      <Play className="w-4 h-4" /> {livePlayer.has_time_clock === true ? 'Resume Timer' : 'Back In Play'}
                    </button>
                  ) : (
                    <button onClick={() => handleCashSessionAction(addTimePlayer, 'pause')} disabled={busy}
                      className="cmd-device-key py-3 rounded-xl text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50">
                      <Pause className="w-4 h-4" /> {livePlayer.has_time_clock === true ? 'Pause Timer' : 'Mark Away'}
                    </button>
                  )}
                  <SatinButton variant="secondary" onClick={() => handleCashSessionAction(addTimePlayer, 'meal_break')} disabled={busy}
                    className="py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50">
                    <UtensilsCrossed className="w-4 h-4" /> 30-Min Meal
                  </SatinButton>
                  <SatinButton variant="danger" onClick={() => handleCashSessionAction(addTimePlayer, 'missed_blinds')} disabled={busy}
                    className="py-3 rounded-xl border border-[#EF4444]/40 text-[#EF4444] text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50">
                    <AlertTriangle className="w-4 h-4" /> Missed Blind
                  </SatinButton>
                  <SatinButton variant="secondary" onClick={() => { setCashMoveSeatFor(addTimePlayer); setAddTimePlayer(null); }} disabled={busy}
                    className="py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50">
                    <ArrowRightLeft className="w-4 h-4" /> Move Seat
                  </SatinButton>
                </div>
                )}

                {/* Away / TMW (15m) & Meal Lock (45m / 60m) Seat Timers */}
                {(() => {
                  const modalTimer = seatTimers[String(addTimePlayer.seat_number)] || null;
                  const modalRem = modalTimer && timerNowMs !== null
                    ? Math.max(0, Math.ceil((modalTimer.expiresAt - timerNowMs) / 1000))
                    : null;
                  const modalExpired = Boolean(modalTimer && modalRem !== null && modalRem <= 0);
                  return (
                    <div className="border-t border-[#445E77]/60 pt-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider">
                          Away / TMW &amp; Meal Lock Timers
                        </p>
                        {modalTimer && modalRem !== null && (
                          <span className={`text-xs font-mono font-extrabold px-2 py-0.5 rounded-full ${
                            modalExpired
                              ? 'bg-[#EF4444]/20 text-[#EF4444] border border-[#EF4444]/50'
                              : 'bg-[#1054AE]/15 text-[#F2F7FF] border border-[#1054AE]/40'
                          }`}>
                            {modalTimer.shortLabel} · {formatCountdown(modalRem)}
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        {SEAT_TIMER_PRESETS.map((preset) => (
                          <button
                            key={preset.kind}
                            type="button"
                            onClick={() => startSeatTimer(addTimePlayer.seat_number, preset, addTimePlayer.player_name)}
                            aria-pressed={modalTimer?.kind === preset.kind}
                            className="cmd-device-key py-2.5 px-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1"
                          >
                            <Timer className="w-3.5 h-3.5 shrink-0" />
                            <span>{preset.label}</span>
                          </button>
                        ))}
                      </div>
                      {modalTimer && (
                        <div className="flex gap-2">
                          {modalExpired && (
                            <button
                              type="button"
                              onClick={() => callFloorToPickUp(addTimePlayer.seat_number, modalTimer)}
                              data-tone="danger" className="cmd-device-key flex-1 py-2.5 rounded-xl text-white text-xs font-extrabold flex items-center justify-center gap-1.5"
                            >
                              <Bell className="w-4 h-4" /> Call Floor To Pick Up
                            </button>
                          )}
                          <SatinButton variant="secondary"
                            type="button"
                            onClick={() => clearSeatTimer(addTimePlayer.seat_number)}
                            className="flex-1 py-2.5 rounded-xl border border-[#445E77] text-[#BDD0E2] text-xs font-bold"
                          >
                            Clear Seat Timer
                          </SatinButton>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Add Time Controls (time-billing sessions only) */}
                {livePlayer.has_time_clock === true && (
                <div className="border-t border-[#445E77]/60 pt-3 space-y-2.5">
                  <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider">Add Time</p>
                  <div className="grid grid-cols-4 gap-2">
                    {[30, 60, 120, 180].map(m => (
                      <SatinButton variant={addTimeMinutes === String(m) ? 'primary' : 'secondary'} key={m} onClick={() => setAddTimeMinutes(String(m))}
                        className={`px-1.5 py-3 rounded-xl text-sm font-semibold ${addTimeMinutes === String(m) ? 'text-white' : 'text-[#BDD0E2]'}`}>
                        +{m >= 60 ? `${m / 60}hr` : `${m}m`}
                      </SatinButton>
                    ))}
                  </div>
                  <SatinButton variant="primary" onClick={addTime} disabled={busy}
                    className="w-full py-3.5 rounded-xl text-white font-semibold active:bg-[#22558D] disabled:opacity-50 flex items-center justify-center gap-2">
                    {addingTime ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Add +{addTimeMinutes} Min
                  </SatinButton>
                </div>
                )}

                <button onClick={() => removePlayer(addTimePlayer)} disabled={busy}
                  data-tone="danger" className="cmd-device-key w-full py-3 rounded-xl text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
                  {removingPlayer ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserX className="w-4 h-4" />} Remove Player
                </button>
              </div>
            </div>
          );
        })()}

        {/* CASH MOVE SEAT MODAL */}
        {cashMoveSeatFor && (() => {
          const takenSeats = new Set(seatedPlayers.map(p => p.seat_number));
          const openSeats = Array.from({ length: maxSeats }, (_, i) => i + 1).filter(s => !takenSeats.has(s));
          return (
            <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/75 flex items-end justify-center" onClick={() => setCashMoveSeatFor(null)}>
              <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-4" onClick={e => e.stopPropagation()}>
                <h3 className="text-lg font-bold text-white">Move {cashMoveSeatFor.player_name} (S{cashMoveSeatFor.seat_number})</h3>
                {openSeats.length === 0 ? (
                  <p className="text-sm text-[#BDD0E2]">No Open Seats At Table {tableNumber}.</p>
                ) : (
                  <div className="grid grid-cols-5 gap-2">
                    {openSeats.map(s => (
                      <SatinButton variant="primary" key={s} onClick={() => handleCashSessionAction(cashMoveSeatFor, 'move', { target_seat: s })}
                        disabled={cashActionBusy !== ''}
                        className="px-1.5 py-3 rounded-xl text-white font-bold text-sm active:bg-[#0A4AA8] disabled:opacity-50">
                        S{s}
                      </SatinButton>
                    ))}
                  </div>
                )}
                <SatinButton variant="secondary" onClick={() => setCashMoveSeatFor(null)} className="w-full py-3 rounded-xl text-[#BDD0E2] text-sm font-semibold">Cancel</SatinButton>
              </div>
            </div>
          );
        })()}

        {/* HIGH HAND ALERT MODAL */}
        {highHandModal && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setHighHandModal(false)}>
            <div className="bg-[#0A1829] border-2 border-[#1054AE]/40 rounded-2xl w-full max-w-sm p-5 space-y-4" onClick={e => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <Trophy className="w-5 h-5 text-[#F2F7FF]" /> High Hand Alert
                </h3>
                <SatinButton variant="secondary" onClick={() => setHighHandModal(false)} aria-label="Close" style={{ minWidth: 44, minHeight: 44 }} className="p-1.5 rounded-lg text-[#BDD0E2]">
                  <X className="w-4 h-4" />
                </SatinButton>
              </div>
              <div>
                <label className="text-xs font-semibold text-[#BDD0E2] block mb-1">Player Name *</label>
                <input type="text" value={hhPlayerName} onChange={e => setHhPlayerName(e.target.value)}
                  placeholder="Seated Player Name"
                  className="w-full px-3 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-white text-sm focus:outline-none focus:border-[#1054AE]" />
              </div>
              <div>
                <label className="text-xs font-semibold text-[#BDD0E2] block mb-1">Hand Description *</label>
                <input type="text" value={hhDescription} onChange={e => setHhDescription(e.target.value)}
                  placeholder="Aces Full Of Kings, Quad Jacks..."
                  className="w-full px-3 py-3 rounded-xl bg-[#040D18] border border-[#445E77] text-white text-sm focus:outline-none focus:border-[#1054AE]" />
              </div>
              <div className="flex gap-2.5">
                <SatinButton variant="secondary" onClick={() => setHighHandModal(false)} className="flex-1 py-3 rounded-xl text-[#BDD0E2] text-sm font-semibold">Cancel</SatinButton>
                <SatinButton variant="primary" onClick={submitHighHandAlert} disabled={hhSubmitting || !hhPlayerName.trim() || !hhDescription.trim()}
                  className="flex-1 py-3 rounded-xl text-white text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-1.5">
                  {hhSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  Submit Alert
                </SatinButton>
              </div>
            </div>
          </div>
        )}

        {/* TOURNAMENT ACTION MODAL - the full Tournament Director action set */}
        {tournamentActionPlayer && (() => {
          const p = tournamentActionPlayer;
          const isEliminated = p.status === 'eliminated' || p.status === 'winner';
          const pPendingVerify = isTournamentSeatPending(p);
          const pEntryId = p.entry_id || p.id || '';
          const busy = tdBusy !== '' || verifyingEntryId === pEntryId || runnerBusyKey !== '';
          const pRunner = activeRunnerForPlayer(p);
          const mystery = isMysteryBounty(tournamentMode);
          const isBountyTournament = mystery || Number(tournamentMode?.bounty_amount || 0) > 0;
          const otherLiveSeats = displayPlayers
            .filter((pl) => String(pl.entry_id || pl.id || '') !== String(pEntryId) && pl.status !== 'eliminated')
            .sort((a, b) => (Number(a.seat_number) || 0) - (Number(b.seat_number) || 0));
          return (
            <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-end justify-center" onClick={() => { setBountyPickerActive(false); setTournamentActionPlayer(null); }}>
              <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-3 max-h-[88vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-full bg-[#1054AE]/15 flex items-center justify-center flex-shrink-0">
                    <span className="text-lg font-bold text-[#F2F7FF]">S{p.seat_number}</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-lg font-bold text-white truncate">{p.player_name}</h3>
                    <p className="text-sm text-[#BDD0E2]">
                      {Number(p.current_chips) > 0
                        ? `${Number(p.current_chips).toLocaleString()} Chips`
                        : 'No Chips Recorded'}
                      {resolveSeatBountyValue(p) > 0 ? ` · Live Bounty ${formatTournamentCurrency(resolveSeatBountyValue(p), tournamentCurrency)}` : ''}
                      {p.rebuy_count > 0 ? `, ${Number(p.rebuy_count).toLocaleString()} Rebuy${p.rebuy_count === 1 ? '' : 's'}` : ''}
                      {p.addon_taken ? ', Add-On Taken' : ''}
                      {Number(p.bounties_collected) > 0 ? `, ${Number(p.bounties_collected)} Bounties` : ''}
                    </p>
                  </div>
                  {pRunner && (() => {
                    const pRunnerKind = String(pRunner.runner_type || pRunner.details?.runner_type || pRunner.request_type || '');
                    const pRunnerPrefix = pRunnerKind === 'addon_runner' ? 'Add-On ' : pRunnerKind === 'rebuy_runner' ? 'Rebuy ' : '';
                    return (
                      <span className="text-[11px] font-extrabold px-2.5 py-1 rounded-full bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF] shrink-0">
                        {String(pRunner.status || '').toLowerCase() === 'en_route' || String(pRunner.status || '').toLowerCase() === 'acknowledged'
                          ? `${pRunnerPrefix}Runner En Route`
                          : `${pRunnerPrefix}Runner Requested`}
                      </span>
                    );
                  })()}
                </div>

                {bountyPickerActive && mystery ? (
                  <MysteryKnockoutPicker
                    key={`${tournamentMode.tournament_id}:${pEntryId}:${p.seat_number}`}
                    player={p}
                    players={seatedPlayers}
                    tableNumber={tableNumber}
                    tournamentId={tournamentMode.tournament_id}
                    busy={isPreview || busy || Boolean(bustingOut)}
                    onBack={() => setBountyPickerActive(false)}
                    onConfirm={(knockout) => {
                      bustOutPlayer(p, { knockout });
                      setTournamentActionPlayer(null);
                    }}
                  />
                ) : bountyPickerActive ? (
                  <div className="space-y-2.5 pt-1" data-testid="bounty-knockout-picker">
                    <div className="p-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]">
                      <p className="text-sm font-extrabold text-[#F2F7FF]">Eliminated By Which Seat?</p>
                      <p className="text-xs text-[#FCA5A5] mt-0.5">
                        Live Bounty: {formatTournamentCurrency(resolveSeatBountyValue(p) || Number(tournamentMode?.bounty_amount || 0), tournamentCurrency)} · Select Eliminating Seat For {p.player_name}
                      </p>
                    </div>
                    <div className="space-y-1.5 max-h-60 overflow-y-auto">
                      {otherLiveSeats.map((killer) => {
                        const killerEntryId = killer.entry_id || killer.id;
                        return (
                          <SatinButton
                            key={killerEntryId || killer.seat_number}
                            variant="primary"
                            disabled={busy}
                            onClick={() => {
                              bustOutPlayer(p, {
                                eliminatedByEntryId: killerEntryId,
                                eliminatedBySeat: killer.seat_number,
                              });
                              setTournamentActionPlayer(null);
                            }}
                            className="w-full py-3 px-3 rounded-xl text-left flex items-center justify-between text-sm font-bold"
                          >
                            <span>Seat {killer.seat_number} · {killer.player_name}</span>
                            <span className="text-xs text-[#BDD0E2]">Award Bounty</span>
                          </SatinButton>
                        );
                      })}
                      <SatinButton
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          bustOutPlayer(p, { eliminatedByEntryId: null, eliminatedBySeat: null });
                          setTournamentActionPlayer(null);
                        }}
                        className="w-full py-3 rounded-xl text-sm font-bold"
                      >
                        Unknown / Split
                      </SatinButton>
                    </div>
                    <SatinButton
                      variant="secondary"
                      onClick={() => setBountyPickerActive(false)}
                      className="w-full py-2.5 rounded-xl text-xs font-bold"
                    >
                      Back
                    </SatinButton>
                  </div>
                ) : (
                  <>
                    {pPendingVerify && (
                      <div className="rounded-xl bg-[#EF4444]/15 border border-[#EF4444] p-3 space-y-2">
                        <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wide text-[#FCA5A5]">
                          <AlertTriangle className="w-4 h-4 text-[#EF4444]" aria-hidden="true" />
                          Pending Verification - Confirm Player Seated
                        </div>
                        <SatinButton
                          variant="primary"
                          onClick={() => verifyTournamentPlayer(p)}
                          disabled={isPreview || busy}
                          className="w-full py-3.5 rounded-xl text-white text-base font-extrabold flex items-center justify-center gap-2 disabled:opacity-50"
                        >
                          {verifyingEntryId === pEntryId ? <Loader2 className="w-5 h-5 animate-spin" /> : <CheckCircle2 className="w-5 h-5" />}
                          Verify Player Active
                        </SatinButton>
                      </div>
                    )}

                    {effectiveDealerShotClockEnabled && effectiveDealerTimeBankChips > 0 && !isEliminated && (
                      <SatinButton
                        variant="secondary"
                        disabled={getDealerSeatTimeBanksLeft(p.seat_number) <= 0}
                        onClick={() => {
                          spendDealerSeatTimeBank(p.seat_number, p.player_name);
                          setTournamentActionPlayer(null);
                        }}
                        className="w-full py-3.5 rounded-xl border border-[#1054AE] text-[#F2F7FF] text-sm font-extrabold flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        <Timer className="w-5 h-5" />
                        +{dealerShotClockCfg.time_bank_seconds}s Time Bank ({getDealerSeatTimeBanksLeft(p.seat_number)}× Left)
                      </SatinButton>
                    )}

                    <SatinButton variant="primary" onClick={() => {
                      setChipEntryPlayer(p);
                      setChipEntryValue(String(p.current_chips ?? ''));
                      setTournamentActionPlayer(null);
                    }}
                      className="w-full py-4 rounded-xl text-white text-lg font-semibold flex items-center justify-center gap-3 active:bg-[#0A4AA8]">
                      <DollarSign className="w-6 h-6" /> Enter Chip Count
                    </SatinButton>

                    <div className="grid grid-cols-2 gap-3">
                      <SatinButton variant="primary" onClick={() => rebuyPlayer(p)} disabled={busy}
                        className="py-4 rounded-xl text-white text-base font-semibold flex items-center justify-center gap-2 active:bg-[#22558D] disabled:opacity-50">
                        {tdBusy === 'rebuy' ? <Loader2 className="w-5 h-5 animate-spin" /> : <Coins className="w-5 h-5" />} Rebuy
                      </SatinButton>
                      <button onClick={() => addonPlayer(p)} disabled={busy}
                        className="cmd-device-key py-4 rounded-xl text-base font-semibold flex items-center justify-center gap-2 active:bg-[#1054AE]/25 disabled:opacity-50">
                        {tdBusy === 'addon' ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />} Add-On
                      </button>
                    </div>

                    {(tournamentMode?.allows_rebuys !== false || tournamentMode?.allows_addon !== false) && (
                      <div className="grid grid-cols-2 gap-2">
                        {tournamentMode?.allows_rebuys !== false && (
                          <SatinButton
                            variant="secondary"
                            disabled={isPreview || busy}
                            onClick={() => requestTournamentRunner(p, 'rebuy_runner')}
                            className="py-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5"
                          >
                            {runnerBusyKey === `${pEntryId}:rebuy_runner` ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bell className="w-4 h-4" />}
                            Request Rebuy Runner
                          </SatinButton>
                        )}
                        {tournamentMode?.allows_addon !== false && (
                          <SatinButton
                            variant="secondary"
                            disabled={isPreview || busy}
                            onClick={() => requestTournamentRunner(p, 'addon_runner')}
                            className="py-3 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5"
                          >
                            {runnerBusyKey === `${pEntryId}:addon_runner` ? <Loader2 className="w-4 h-4 animate-spin" /> : <Bell className="w-4 h-4" />}
                            Request Add-On Runner
                          </SatinButton>
                        )}
                      </div>
                    )}

                    <button onClick={() => { setMovePlayerFor(p); setTournamentActionPlayer(null); }} disabled={busy}
                      data-tone="primary" className="cmd-device-key w-full py-4 rounded-xl text-white text-lg font-semibold flex items-center justify-center gap-3 disabled:opacity-50">
                      <ArrowRightLeft className="w-6 h-6" /> Move Player
                    </button>

                    {!isEliminated && (
                      <button onClick={() => {
                        if (isBountyTournament) {
                          setBountyPickerActive(true);
                        } else {
                          bustOutPlayer(p);
                          setTournamentActionPlayer(null);
                        }
                      }} disabled={busy}
                        data-tone="danger" className="cmd-device-key w-full py-4 rounded-xl text-white text-lg font-semibold flex items-center justify-center gap-3 disabled:opacity-50">
                        <UserX className="w-6 h-6" /> Bust Out
                      </button>
                    )}

                    {(isEliminated || (lastBusted && lastBusted.entry_id === (p.entry_id || p.id))) && (
                      <SatinButton variant="secondary" onClick={() => restoreEntry(p.entry_id || p.id, p.player_name)} disabled={busy}
                        className="w-full py-4 rounded-xl border border-[#5A7590] text-[#F2F7FF] text-base font-semibold flex items-center justify-center gap-3 active:bg-[#1B3753] disabled:opacity-50">
                        {tdBusy === 'restore' ? <Loader2 className="w-5 h-5 animate-spin" /> : <RotateCcw className="w-5 h-5" />} Undo Bust
                      </SatinButton>
                    )}

                    <SatinButton variant="secondary" onClick={() => { setBountyPickerActive(false); setTournamentActionPlayer(null); }}
                      className="w-full py-3 rounded-xl text-[#BDD0E2] text-sm font-medium active:bg-[#1B3753]">
                      Cancel
                    </SatinButton>
                  </>
                )}
              </div>
            </div>
          );
        })()}

        {/* EMPTY SEAT ACTIONS - Tournament mode */}
        {tournamentMode && emptySeatAction && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-end justify-center" onClick={() => setEmptySeatAction(null)}>
            <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-3 max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-white">Seat {emptySeatAction} Is Open</h3>
              <SatinButton
                variant="primary"
                disabled={isPreview || tdBusy !== ''}
                onClick={() => {
                  const seatTarget = emptySeatAction;
                  setEmptySeatAction(null);
                  openScanner(seatTarget, { tournamentScan: true });
                }}
                className="w-full py-4 rounded-xl text-white text-base font-bold flex items-center justify-center gap-2.5 disabled:opacity-50"
              >
                <ScanLine className="w-5 h-5" /> Scan Player QR (Register &amp; Seat)
              </SatinButton>
              {(tournamentMode.alternates || []).length > 0 ? (
                <>
                  <p className="text-sm text-[#BDD0E2]">Seat Alternate Here</p>
                  {(tournamentMode.alternates || []).slice(0, 8).map(alt => (
                    <SatinButton variant="primary" key={alt.entry_id} onClick={() => promoteAlternateToSeat(alt, emptySeatAction)} disabled={tdBusy !== ''}
                      className="w-full py-3.5 rounded-xl text-white text-base font-semibold flex items-center justify-center gap-2 active:bg-[#22558D] disabled:opacity-50">
                      {tdBusy === 'promote' ? <Loader2 className="w-5 h-5 animate-spin" /> : <Users className="w-5 h-5" />}
                      {alt.player_name}, Queue {Number(alt.queue_position || 0).toLocaleString()}
                    </SatinButton>
                  ))}
                </>
              ) : (
                <p className="text-sm text-[#BDD0E2]">No Alternates Are Waiting.</p>
              )}
              <SatinButton variant="primary" onClick={() => { setSeatMovePicker(emptySeatAction); setEmptySeatAction(null); }} disabled={tdBusy !== ''}
                className="w-full py-4 rounded-xl text-white text-lg font-semibold flex items-center justify-center gap-3 active:bg-[#0A4AA8] disabled:opacity-50">
                <ArrowRightLeft className="w-6 h-6" /> Move A Player Here
              </SatinButton>
              <SatinButton variant="secondary" onClick={() => setEmptySeatAction(null)}
                className="w-full py-3 rounded-xl text-[#BDD0E2] text-sm font-medium active:bg-[#1B3753]">
                Cancel
              </SatinButton>
            </div>
          </div>
        )}

        {/* MOVE A PLAYER INTO THIS SEAT - candidate list from floor-view tables */}
        {tournamentMode && seatMovePicker && (() => {
          const candidates = [];
          (tournamentMode.tables || []).forEach(t => {
            (t.players || []).forEach(pl => {
              if (String(t.table_number) === String(tableNumber) && pl.seat_number === seatMovePicker) return;
              candidates.push({ ...pl, from_table: t.table_number });
            });
          });
          return (
            <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-end justify-center" onClick={() => setSeatMovePicker(null)}>
              <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-3 max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <h3 className="text-lg font-bold text-white">Move A Player To Seat {seatMovePicker}</h3>
                {candidates.length === 0 ? (
                  <p className="text-sm text-[#BDD0E2]">No Other Players Are Seated In This Tournament.</p>
                ) : candidates.map(c => (
                  <SatinButton variant="secondary" key={c.entry_id} onClick={() => movePlayerToSeat(c, parseInt(tableNumber), seatMovePicker)} disabled={tdBusy !== ''}
                    className="w-full py-3 px-3 rounded-xl border border-[#445E77] text-left flex items-center gap-3 active:bg-[#132A42] disabled:opacity-50">
                    <span className="text-xs font-bold text-[#F2F7FF] w-16 flex-shrink-0">T{c.from_table} S{c.seat_number}</span>
                    <span className="text-sm text-white flex-1 truncate">{c.player_name}</span>
                    <span className="text-xs font-mono text-[#BDD0E2]">{Number(c.current_chips || 0).toLocaleString()}</span>
                  </SatinButton>
                ))}
                <SatinButton variant="secondary" onClick={() => setSeatMovePicker(null)}
                  className="w-full py-3 rounded-xl text-[#BDD0E2] text-sm font-medium active:bg-[#1B3753]">
                  Cancel
                </SatinButton>
              </div>
            </div>
          );
        })()}

        {/* MOVE PLAYER - seat picker built from the floor-view table list */}
        {tournamentMode && movePlayerFor && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-end justify-center" onClick={() => setMovePlayerFor(null)}>
            <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-3 max-h-[85vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-white">Move {movePlayerFor.player_name}</h3>
              <p className="text-sm text-[#BDD0E2]">Pick An Open Seat</p>
              {(tournamentMode.tables || []).length === 0 && (
                <p className="text-sm text-[#93A9C0]">No Tables Are Reporting Yet. Refresh And Try Again.</p>
              )}
              {(tournamentMode.tables || []).map(t => {
                const taken = new Set((t.players || []).map(pl => pl.seat_number));
                const tableMax = t.max_seats || 9;
                const openSeats = Array.from({ length: tableMax }, (_, i) => i + 1)
                  .filter(s => !taken.has(s))
                  .filter(s => !(String(t.table_number) === String(tableNumber) && s === movePlayerFor.seat_number));
                return (
                  <div key={t.table_number} className="bg-[#040D18] rounded-xl p-3">
                    <div className="flex items-center justify-between mb-2">
                      <p className="text-sm font-bold text-white">Table {t.table_number}</p>
                      <p className="text-xs text-[#BDD0E2]">{Number(t.player_count || 0).toLocaleString()} / {Number(tableMax).toLocaleString()} Seated</p>
                    </div>
                    {openSeats.length === 0 ? (
                      <p className="text-xs text-[#93A9C0]">No Open Seats</p>
                    ) : (
                      <div className="grid grid-cols-5 gap-2">
                        {openSeats.map(s => (
                          <SatinButton variant="primary" key={s} onClick={() => movePlayerToSeat(movePlayerFor, t.table_number, s)} disabled={tdBusy !== ''}
                            className="px-1.5 py-2.5 rounded-lg text-[#F2F7FF] text-sm font-semibold active:bg-[#0C55C0] disabled:opacity-50">
                            S{s}
                          </SatinButton>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              <SatinButton variant="secondary" onClick={() => setMovePlayerFor(null)}
                className="w-full py-3 rounded-xl text-[#BDD0E2] text-sm font-medium active:bg-[#1B3753]">
                Cancel
              </SatinButton>
            </div>
          </div>
        )}

        {/* TOURNAMENT NOTICE - auto-break, promoted alternate, restore result */}
        {tdNotice && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center px-4" onClick={() => setTdNotice(null)}>
            <div className="bg-[#0A1829] rounded-2xl w-full max-w-sm p-6" onClick={e => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-white mb-3">{tdNotice.title}</h3>
              <div className="space-y-1.5 mb-5">
                {(tdNotice.lines || []).map((line, i) => (
                  <p key={i} className="text-sm text-[#BDD0E2]">{line}</p>
                ))}
              </div>
              <div className="flex gap-3">
                {tdNotice.confirmReplaceQr && (
                  <SatinButton
                    variant="primary"
                    disabled={tdBusy !== ''}
                    onClick={async () => {
                      const qr = tdNotice.confirmReplaceQr;
                      setTdNotice(null);
                      await dealerScanIn(qr, { confirmReplace: true });
                    }}
                    className="flex-1 py-3 rounded-xl text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    Replace {tdNotice.confirmReplaceName || 'Current Dealer'}
                  </SatinButton>
                )}
                {tdNotice.canUndoDealerPush && (
                  <SatinButton
                    variant="secondary"
                    disabled={tdBusy !== ''}
                    onClick={async () => {
                      const vid = resolveVenueId();
                      if (!vid) return;
                      setTdBusy('undo_dealer_push');
                      try {
                        const res = await createDealerFetch(vid)('/api/commander/dealers/undo-push', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ venue_id: vid }),
                        });
                        const json = await readJson(res);
                        if (res.ok && json?.success) {
                          setTdNotice(null);
                          setCurrentDealer(null);
                          setToast({ type: 'success', text: 'Dealer Push Undone' });
                          fetchTableRef.current?.();
                          fetchTabletSyncRef.current?.();
                          broadcastChange('dealers');
                          broadcastChange('tables');
                        } else {
                          setToast({ type: 'error', text: apiError(json, 'Unable To Undo Dealer Push') });
                        }
                      } catch {
                        setToast({ type: 'error', text: 'Network Error Undoing Dealer Push' });
                      } finally {
                        setTdBusy('');
                      }
                    }}
                    className="flex-1 py-3 rounded-xl text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#1B3753] disabled:opacity-50"
                  >
                    {tdBusy === 'undo_dealer_push' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />} Wrong Table? Undo Push
                  </SatinButton>
                )}
                {lastBusted && (
                  <SatinButton variant="secondary" onClick={() => restoreEntry(lastBusted.entry_id, lastBusted.player_name)} disabled={tdBusy !== ''}
                    className="flex-1 py-3 rounded-xl text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#1B3753] disabled:opacity-50">
                    {tdBusy === 'restore' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />} Undo Bust
                  </SatinButton>
                )}
                <SatinButton variant="primary" onClick={() => setTdNotice(null)}
                  className="flex-1 py-3 rounded-xl text-white text-sm font-semibold active:bg-[#0A4AA8]">
                  Got It
                </SatinButton>
              </div>
            </div>
          </div>
        )}

        {/* UNDO BUST CONFIRMATION - 409 PAYOUT_RECORDED, confirm then force */}
        {restoreConfirm && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center px-4" onClick={() => setRestoreConfirm(null)}>
            <div className="bg-[#0A1829] rounded-2xl w-full max-w-sm p-6 text-center" onClick={e => e.stopPropagation()}>
              <div className="w-14 h-14 rounded-full bg-[#1054AE]/10 flex items-center justify-center mx-auto mb-3">
                <AlertTriangle className="w-7 h-7 text-[#F2F7FF]" />
              </div>
              <h3 className="text-lg font-bold text-white mb-2">Payout Already Recorded</h3>
              <p className="text-sm text-[#BDD0E2] mb-5">{restoreConfirm.message}</p>
              <div className="flex gap-3">
                <SatinButton variant="secondary" onClick={() => setRestoreConfirm(null)}
                  className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-semibold active:bg-[#1B3753]">Cancel</SatinButton>
                <button onClick={() => restoreEntry(restoreConfirm.entry_id, restoreConfirm.player_name, true)} disabled={tdBusy !== ''}
                  data-tone="danger" className="cmd-device-key flex-1 py-3 rounded-xl text-white font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
                  {tdBusy === 'restore' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RotateCcw className="w-4 h-4" />} Undo Anyway
                </button>
              </div>
            </div>
          </div>
        )}

        {/* CHIP ENTRY MODAL - Tournament mode */}
        {chipEntryPlayer && (
          <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/70 flex items-end justify-center" onClick={() => setChipEntryPlayer(null)}>
            <div className="bg-[#0A1829] rounded-t-2xl w-full max-w-lg p-5 space-y-4" onClick={e => e.stopPropagation()}>
              <h3 className="text-lg font-bold text-white">
                S{chipEntryPlayer.seat_number}, {chipEntryPlayer.player_name}
              </h3>
              <p className="text-sm text-[#BDD0E2]">
                Current: <span className="font-mono font-bold text-white">
                  {Number(chipEntryPlayer.current_chips) > 0 ? Number(chipEntryPlayer.current_chips).toLocaleString() : 'Not Set'}
                </span>
              </p>
              <input
                type="number"
                inputMode="numeric"
                min={0} max={2000000000} step={1} disabled={savingChips}
                value={chipEntryValue}
                onChange={e => setChipEntryValue(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && chipEntryValue) updatePlayerChips(); }}
                placeholder="Enter Chip Count"
                autoFocus
                className="w-full px-4 py-4 bg-[#040D18] border-2 border-[#445E77] rounded-xl text-2xl font-mono font-bold text-white text-center focus:border-[#1054AE] focus:outline-none"
              />
              <div className="flex gap-3">
                <SatinButton variant="secondary" onClick={() => { setChipEntryPlayer(null); setChipEntryValue(''); }}
                  className="flex-1 py-3 rounded-xl text-[#F2F7FF] font-medium active:bg-[#1B3753]">Cancel</SatinButton>
                <SatinButton variant="primary" onClick={updatePlayerChips} disabled={isPreview || savingChips || !chipEntryValue}
                  className="flex-1 py-3 rounded-xl text-white font-semibold active:bg-[#22558D] disabled:opacity-50 flex items-center justify-center gap-2">
                  {savingChips ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  {savingChips ? 'Saving...' : 'Save Chips'}
                </SatinButton>
              </div>
            </div>
          </div>
        )}
        {/* LAZY WAVE 4: BATCH VERIFY TABLE ROSTER MODAL */}
        {batchVerifyOpen && tournamentMode && !isPreview && (
          <TabletBatchVerifyModal
            open={batchVerifyOpen}
            onClose={() => setBatchVerifyOpen(false)}
            tournamentId={tournamentMode.tournament_id}
            tournamentName={tournamentMode.name}
            tableNumber={tableNumber}
            venueId={effectiveVenueId}
            players={seatedPlayers}
            fetchFn={createDealerFetch(effectiveVenueId)}
            preview={isPreview}
            onVerified={(summary) => {
              setToast({
                type: 'success',
                text: `Verified ${summary?.verified_count ?? 0} Present${summary?.absent_count ? ` · ${summary.absent_count} Absent` : ''}`,
              });
              broadcastChange('tournaments');
              broadcastChange('tables');
              fetchTable();
              fetchTabletSync();
            }}
            onQueuedOffline={() => {
              refreshOfflineQueueState();
              setToast({ type: 'success', text: 'Offline - Roster Verification Queued For Sync' });
            }}
          />
        )}

        {/* LAZY WAVE 4: BREAK-TIME RAPID CHIP-COUNT MODAL */}
        {chipCountModalOpen && tournamentMode && !isPreview && (
          <DealerChipCountModal
            open={chipCountModalOpen}
            onClose={() => setChipCountModalOpen(false)}
            tournamentId={tournamentMode.tournament_id}
            tableNumber={tableNumber}
            players={seatedPlayers}
            averageStack={tournamentMode.average_stack || 0}
            totalChipsInPlay={tournamentMode.total_chips_in_play || 0}
            fetchFn={createDealerFetch(effectiveVenueId)}
            preview={isPreview}
            onSaved={() => {
              broadcastChange('tournaments');
              broadcastChange('tables');
              fetchTable();
            }}
          />
        )}

        {/* LAZY WAVE 4: MANAGER-PIN-GATED TABLE AUDIT DRAWER */}
        {auditDrawerOpen && !isPreview && (
          <TabletAuditDrawer
            open={auditDrawerOpen}
            onClose={() => {
              setAuditDrawerOpen(false);
              setAuditStaffSession(null);
            }}
            tableNumber={tableNumber}
            venueId={effectiveVenueId}
            staffSession={auditStaffSession}
            fetchFn={createDealerFetch(effectiveVenueId)}
            onRequirePin={() => {
              setAuditDrawerOpen(false);
              setAuditStaffSession(null);
              openDealerPinModal('audit');
            }}
          />
        )}

        {/* OVERNIGHT DIM / BURN-IN OVERLAY */}
        {!isPreview && kioskDimmed && !revokedState.revoked && (
          <div
            role="button"
            tabIndex={0}
            aria-label="Wake Dimmed Dealer Tablet"
            data-testid="dealer-kiosk-dim-overlay"
            data-dark-surface="true"
            onClick={wakeKioskDim}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') wakeKioskDim(); }}
            style={{
              position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 55,
              background: 'rgba(4,13,24,0.96)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              cursor: 'pointer',
            }}
          >
            <div style={{
              transform: `translate(${dimDriftOffset.x}px, ${dimDriftOffset.y}px)`,
              transition: 'transform 1.2s ease-in-out',
              textAlign: 'center',
              padding: 24,
            }}>
              <p className="text-xs font-bold uppercase tracking-widest text-[#9FB3C8]">
                {clubName || 'Poker Room'} · Table {tableNumber}
              </p>
              <p className="text-5xl font-mono font-black text-[#BDD0E2] mt-2">
                {timerNowMs ? new Date(timerNowMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '--:--'}
              </p>
              {nextTournament && (
                <p className="text-sm font-bold text-[#BDD0E2] mt-4">
                  Next Event: {nextTournament.name || 'Tournament'}
                </p>
              )}
              <p className="text-xs text-[#93A9C0] mt-4">Tap Anywhere To Wake Display</p>
            </div>
          </div>
        )}

        {/* FLASHING PING IDENTIFY MODAL */}
        {pingActive && !isPreview && (
          <div data-dark-surface="true">
            <SatinDialog
              id="dealer-tablet-ping"
              open
              onDismiss={dismissPing}
              label={`Identify This Tablet - Table ${tableNumber}`}
              tone="info"
              sheetClassName="w-full max-w-md rounded-2xl border-4 border-[#1054AE] p-7 text-center space-y-4"
              style={{ background: '#0A1829', animation: 'ping-flash 0.9s ease-in-out infinite' }}
            >
              <div data-testid="dealer-ping-modal" className="space-y-4">
                <Radio className="w-14 h-14 text-[#F2F7FF] mx-auto" aria-hidden="true" />
                <h2 className="text-2xl font-black text-[#F2F7FF]">
                  Identify This Tablet - Table {tableNumber}
                </h2>
                <p className="text-sm font-semibold text-[#BDD0E2]">
                  Floor Staff Pinged This Device From Table Tablets.
                </p>
                <SatinButton
                  variant="primary"
                  size="lg"
                  onClick={dismissPing}
                  style={{ minHeight: 52, width: '100%' }}
                >
                  Dismiss Ping
                </SatinButton>
              </div>
            </SatinDialog>
          </div>
        )}

        {/* REVOKED / REASSIGNED RECOVERY SCREEN — yields cleanly while Staff PIN recovery dialog is open */}
        {revokedState.revoked && !isPreview && !pinModalOpen && (
          <div data-dark-surface="true">
            <SatinDialog
              id="dealer-tablet-revoked"
              open
              label="This Tablet Was Revoked Or Reassigned"
              tone="danger"
              sheetClassName="w-full max-w-md rounded-2xl border-2 border-[#EF4444] p-7 text-center space-y-4"
              style={{ background: '#0A1829' }}
            >
              <div data-testid="dealer-revoked-screen" className="space-y-4">
                <ShieldOff className="w-12 h-12 text-[#FCA5A5] mx-auto" aria-hidden="true" />
                <h2 className="text-xl font-black text-[#F2F7FF]">
                  This Tablet Was Revoked Or Reassigned
                </h2>
                <p className="text-sm text-[#BDD0E2] leading-relaxed">
                  {revokedState.reason || 'This Tablet Credential Is No Longer Valid For This Table.'}
                </p>
                {revokedState.reassignedToTable && (
                  <div className="inline-block px-3.5 py-1.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE] text-[#F2F7FF] text-xs font-extrabold">
                    Reassigned To Table {revokedState.reassignedToTable}
                  </div>
                )}
                <div className="flex gap-2.5 flex-wrap">
                  <SatinButton
                    variant="primary"
                    size="lg"
                    onClick={() => {
                      clearDeviceCredential(effectiveVenueId, tableNumber);
                      resetRevokedState();
                      clearKioskPinHandoff();
                      router.push('/commander/table-tablets').catch(() => {});
                    }}
                    style={{ minHeight: 48, flex: 1 }}
                  >
                    Re-Pair Tablet
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="lg"
                    onClick={() => openDealerPinModal('pair')}
                    style={{ minHeight: 48, flex: 1 }}
                  >
                    Enter Staff PIN
                  </SatinButton>
                </div>
              </div>
            </SatinDialog>
          </div>
        )}
      </div>
    
      {effectiveVenueId && (
        <GlobalFloorCallOverlay
          venueId={effectiveVenueId}
          fetcher={createDealerFetch(effectiveVenueId)}
          isPreview={isPreview}
        />
      )}

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8,
          maxWidth: 360,
        }}>
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} aria-label="Dismiss Notification" style={{
            background: 'none', border: 'none', color: '#fff',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8,
            minWidth: 44, minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          }}>×</button>
        </div>
      )}
    </>
  );
}

export async function getServerSideProps(context) {
  return { props: {} };
}
