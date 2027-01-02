/**
 * Membership Gate / Player Kiosk
 * /commander/kiosk
 *
 * Self-service entrance terminal for players entering the poker room:
 * - Check In: Scan Player Card / Search By Name / Search By Phone (persists real DB check-in via /api/commander/members/checkin + waitlist arrival)
 * - Join Waitlist: Scan Card or Enter Name/Phone, select from live spreadable games (game-types + active tables + waitlist), shows instant Queue Position, Estimated Wait, SMS confirmation & Status QR
 * - Check Balances: QR-card scoped balances, play history and personal information
 * - New Member: self sign-up form (player record, no membership; QA wave 2 A21)
 * - 60-second inactivity PII auto-reset back to the Welcome attract screen
 */
import { cashWaitlistProjection, isCashGame } from '../../src/lib/commander/cashWaitlist';
import { parseGameLabel, waitlistGameKey } from '../../src/lib/commander/waitlistGameChoices';
import { requiresWaiverResign } from '../../src/lib/commander/waiverVersionGate';
import { useQrImage } from '../../src/lib/commander/useQrImage';
import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';

const KioskCompRedemptionPanel = dynamic(
  () => import('../../src/components/commander/kiosk/KioskCompRedemptionPanel'),
  { ssr: false }
);
const KioskWaiverResignPanel = dynamic(
  () => import('../../src/components/commander/kiosk/KioskWaiverResignPanel'),
  { ssr: false }
);
const PlayerFreerollProgressPanel = dynamic(
  () => import('../../src/components/commander/player/PlayerFreerollProgressPanel'),
  { ssr: false }
);
const MemberLeagueBadges = dynamic(
  () => import('../../src/components/commander/leagues/MemberLeagueBadges'),
  { ssr: false }
);
import SEOHead from '../../src/components/seo/SEOHead';
import {
  Search, Phone, ChevronRight, Loader2, CheckCircle2,
  AlertTriangle, Plus, X, Timer, QrCode, Camera, ArrowLeft, Delete, MessageSquare, CreditCard,
  Nfc
} from 'lucide-react';
import { SatinButton, SatinBadge, SatinDialog } from '../../src/components/commander/shared/Satin';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useWakeLock from '../../src/hooks/useWakeLock';
import { KioskAction, KioskIcon } from '../../src/components/commander/kiosk/KioskChrome';
const KioskAccountPanel = dynamic(() => import('../../src/components/commander/kiosk/KioskAccountPanel'), { ssr: false });
const KioskRewardsPanel = dynamic(() => import('../../src/components/commander/kiosk/KioskRewardsPanel'), { ssr: false });
const KioskSelfSignup = dynamic(() => import('../../src/components/commander/kiosk/KioskSelfSignup'), { ssr: false });
const RoomAnnouncementBanner = dynamic(() => import('../../src/components/commander/shared/RoomAnnouncementBanner'), { ssr: false });
const KioskNumericKeypad = dynamic(
  () => import('../../src/components/commander/kiosk/KioskSecondaryOverlays').then((m) => m.KioskNumericKeypad),
  { ssr: false }
);
const KioskIdQuickFillDrawer = dynamic(
  () => import('../../src/components/commander/kiosk/KioskSecondaryOverlays').then((m) => m.KioskIdQuickFillDrawer),
  { ssr: false }
);
const KioskSecondaryFlowPanels = dynamic(
  () => import('../../src/components/commander/kiosk/KioskSecondaryFlowPanels'),
  { ssr: false }
);
import useClubBranding from '../../src/lib/commander/useClubBranding';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import {
  JAQK_SAMPLE_PLAYER_CARDS,
  isClubJaqkDemoBrowserSession,
  releaseDemoKioskAndDeviceLocks,
} from '../../src/lib/commander/clubJaqkDemoProspect';
import {
  DEVICE_CREDENTIAL_HEADER,
  getDeviceCredential,
  readAll as readAllDeviceCredentials,
  pairDevice,
} from '../../src/lib/commander/tabletCredentialClient';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { formatPhone, titleCase } from '../../src/lib/commander/formatters';
import { apiData, asArray } from '../../src/lib/commander/apiShape';
import { getCommanderLang, setCommanderLang, t } from '../../src/lib/commander/i18n';
import {
  SUPPORTED_KIOSK_LOCALES,
  getKioskStrings,
  normalizeKioskLocale,
} from '@smarter-poker/commander-shared/lib/commander/kioskI18n';
import { isWebNfcSupported, startNfcScan, parseCardPayload } from '../../src/lib/commander/nfcReader';
import { computeAdaptivePollIntervalMs } from '../../src/lib/commander/pulsePollBackoff';

// Kiosk-scoped locale pills & Korean welcome subset (mirrors commander-shared
// playerLocaleCatalog without bundling the 220-key World Hub catalog into the
// walk-up terminal's First-Load JS).
const PLAYER_LOCALE_OPTIONS = Object.freeze([
  { code: 'en', shortLabel: 'EN' },
  { code: 'es', shortLabel: 'ES' },
  { code: 'vi', shortLabel: 'VI' },
  { code: 'zh', shortLabel: '中文' },
  { code: 'ko', shortLabel: '한국어' },
]);
function normalizePlayerLocale(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s.startsWith('es')) return 'es';
  if (s.startsWith('vi')) return 'vi';
  if (s.startsWith('zh') || s.startsWith('cmn') || s.startsWith('yue')) return 'zh';
  if (s.startsWith('ko')) return 'ko';
  return 'en';
}
const KIOSK_KO_STRINGS = Object.freeze({
  kiosk_welcome: '포커 룸에 오신 것을 환영합니다',
  kiosk_scan_or_phone: '플레이어 카드를 스캔하거나 전화번호를 입력하세요',
  kiosk_check_in: '지금 체크인',
  kiosk_join_waitlist: '웨이팅 리스트 등록',
});
function tPlayer(key) {
  return KIOSK_KO_STRINGS[key] || key;
}
import { useIdlePrivacyClear, DEFAULT_IDLE_PRIVACY_MS } from '../../src/lib/commander/useIdlePrivacyClear';

const IDLE_RESET_MS = 60 * 1000; // 60s PII auto-reset on interactive kiosk screens
const SUCCESS_RESET_MS = 12 * 1000; // 12s auto-reset on success screen

function isKioskTournamentLateRegOpen(tourney) {
  if (!tourney || typeof tourney !== 'object') return false;
  if (typeof tourney.late_reg_open === 'boolean') return tourney.late_reg_open;
  if (typeof tourney.late_registration_open === 'boolean') return tourney.late_registration_open;
  const cs = tourney.clock_state || tourney.settings?.clock_state || {};
  if (typeof cs.late_reg_open === 'boolean') return cs.late_reg_open;
  const lateLevels = Number(tourney.late_registration_levels) || 0;
  if (lateLevels <= 0) return false;
  const currentIdx = Math.max(0, Number(tourney.current_level) || 0);
  const structure = Array.isArray(tourney.blind_structure) ? tourney.blind_structure : [];
  if (structure.length > 0) {
    let playCount = 0;
    for (let i = 0; i <= currentIdx && i < structure.length; i += 1) {
      if (!structure[i]?.is_break && !structure[i]?.isBreak) playCount += 1;
    }
    return playCount <= lateLevels;
  }
  return currentIdx < lateLevels;
}

function resolveKioskTournamentBadge(tourney) {
  const status = String(tourney?.status || '').trim().toLowerCase();
  const cs = (tourney?.clock_state && typeof tourney.clock_state === 'object')
    ? tourney.clock_state
    : ((tourney?.settings?.clock_state && typeof tourney.settings.clock_state === 'object') ? tourney.settings.clock_state : {});
  const onBreak = status === 'break' || Boolean(cs.on_break || tourney?.on_break);
  const isPaused = status === 'paused' || Boolean(cs.status === 'paused' || cs.isPaused || tourney?.is_paused);
  const pauseReason = cs.pause_reason || cs.pauseReason || tourney?.pause_reason || tourney?.pauseReason || null;
  if (onBreak) return { label: 'On Break', tone: 'default' };
  if (isPaused) return { label: pauseReason ? `Paused · ${pauseReason}` : 'Paused', tone: 'danger' };
  if (status === 'final_table') return { label: 'Final Table', tone: 'default' };
  if (status === 'registering' || status === 'registration') return { label: 'Reg Open', tone: 'default' };
  if (status === 'running' || status === 'hand_for_hand') {
    if (isKioskTournamentLateRegOpen(tourney)) return { label: 'Late Reg Open', tone: 'default' };
    if (status === 'hand_for_hand' || cs.hand_for_hand) return { label: 'Hand For Hand', tone: 'danger' };
    return { label: 'In Progress', tone: 'default' };
  }
  return { label: 'Upcoming', tone: 'default' };
}

function liveFormatPhone(value) {
  const digits = String(value || '').replace(/\D/g, '').slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
}

function normalizeScanToken(raw) {
  return parseCardPayload(raw);
}

const KIOSK_DEVICE_TOKEN_KEY = 'commander_kiosk_device_token';
const KIOSK_VENUE_META_KEY = 'commander_kiosk_venue';

export function isRealKioskQrScan(raw) {
  const token = normalizeScanToken(raw);
  if (!token || token.length > 300) return false;
  return /^CMD-\d+-[A-Za-z0-9_-]{4,}$/i.test(token) || /^CMDV2\./i.test(token);
}

export function scrubStaffStorageForLockedKiosk(storage = typeof window !== 'undefined' ? window.localStorage : null) {
  if (!storage) return;
  try {
    const exactStaffKeys = [
      'commander_staff',
      'commander_token',
      'smarter-poker-auth',
      'commander_staff_override',
    ];
    for (const k of exactStaffKeys) {
      try { storage.removeItem(k); } catch { /* ignore */ }
    }
    const keysToRemove = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (!k) continue;
      if (
        k.startsWith('commander_offline_qr_cache_v1_')
        || (k.startsWith('sb-') && k.endsWith('-auth-token'))
      ) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      try { storage.removeItem(k); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      window.sessionStorage.removeItem('commander_staff_override');
      window.sessionStorage.removeItem('commander_accounts_cache');
    } catch { /* ignore */ }
  }
}

function readStoredKioskCredential(hintVenueId = null) {
  if (typeof window === 'undefined') return null;
  try {
    let savedMeta = null;
    try {
      savedMeta = JSON.parse(window.localStorage.getItem(KIOSK_VENUE_META_KEY) || 'null');
    } catch {
      savedMeta = null;
    }
    const directToken = (window.localStorage.getItem(KIOSK_DEVICE_TOKEN_KEY) || '').trim();
    const candidateVenue = hintVenueId || savedMeta?.venue_id || null;
    if (candidateVenue) {
      const slotToken = getDeviceCredential(candidateVenue, null) || directToken;
      if (slotToken) {
        return {
          token: slotToken,
          venueId: candidateVenue,
          venueName: savedMeta?.venue_name || '',
        };
      }
    }
    const allSlots = readAllDeviceCredentials();
    for (const [slotKey, entry] of Object.entries(allSlots)) {
      if (!slotKey.endsWith(':room') || !entry?.token) continue;
      if (entry.expires_at && new Date(entry.expires_at).getTime() <= Date.now()) continue;
      const parsedVenueId = slotKey.slice(0, -':room'.length);
      if (parsedVenueId) {
        return {
          token: entry.token,
          venueId: /^\d+$/.test(parsedVenueId) ? Number(parsedVenueId) : parsedVenueId,
          venueName: savedMeta?.venue_name || '',
        };
      }
    }
    if (directToken && savedMeta?.venue_id) {
      return {
        token: directToken,
        venueId: savedMeta.venue_id,
        venueName: savedMeta.venue_name || '',
      };
    }
  } catch { /* ignore */ }
  return null;
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatStakesLabel(stakes) {
  const s = String(stakes || '').trim();
  if (!s) return '';
  if (s.includes('$')) return s;
  if (s.includes('/')) return s.split('/').map(p => `$${p.trim()}`).join('/');
  return s;
}

function extractErrorMsg(json, fallback) {
  const e = json?.error;
  if (!e) return json?.message || fallback;
  if (typeof e === 'string') return e;
  return e.message || fallback;
}

// A manual lookup can hit multiple members or unrelated waiting players.
// Multiple game entries are safe only when the available identities agree.
function ambiguousLookup(members, entries) {
  if (members.length > 1) return true;
  const member = members[0];
  const names = entries.map(row => row.player_name);
  const phones = entries.map(row => row.player_phone);
  const ids = entries.map(row => row.player_id);
  if (member) {
    names.push(`${member.first_name || ''} ${member.last_name || ''}`);
    phones.push(member.phone);
    ids.push(member.user_id);
  }
  return new Set(names.map(value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean)).size > 1 ||
    new Set(phones.map(value => String(value || '').replace(/\D/g, '').slice(-10)).filter(Boolean)).size > 1 ||
    new Set(ids.filter(Boolean)).size > 1;
}

function checkMemberRestricted(member) {
  if (member?.payment_hold === true) {
    return 'Member Account Has An Active Payment Hold. Please See Staff.';
  }
  const st = String(member?.membership_status || '').toLowerCase();
  if (st === 'banned') return 'Member Is Banned From This Venue. Please See Staff.';
  if (st === 'suspended') return 'Member Account Is Suspended. Please See Staff.';
  return null;
}

function formatAamvaDob(rawDob) {
  const digits = String(rawDob || '').replace(/\D/g, '');
  if (digits.length !== 8) return '';
  const firstFour = parseInt(digits.slice(0, 4), 10);
  if (firstFour >= 1900 && firstFour <= 2099) {
    // YYYYMMDD
    return `${digits.slice(4, 6)}/${digits.slice(6, 8)}/${digits.slice(0, 4)}`;
  }
  // MMDDYYYY
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 8)}`;
}

function parseAamva(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;

  const normalized = text.replace(/\r\n/g, '\n').replace(/[\r\x1e\x1d]/g, '\n');
  const lines = normalized.split('\n').map(l => l.trim()).filter(Boolean);

  const fields = {};
  const extractLine = (line) => {
    const match = line.match(/(?:^|DL|ID)(DCS|DAC|DCT|DAD|DBB|DAA)([^\n]*)/);
    if (match) {
      const code = match[1];
      const val = match[2].trim();
      if (val && !fields[code]) fields[code] = val;
    }
  };

  for (const line of lines) {
    extractLine(line);
  }

  // Fallback for single-line USB wedge scans where newlines were stripped
  if (!fields.DCS && !fields.DAC && !fields.DAA) {
    const knownCodes = '(?:DCS|DAC|DCT|DAD|DBB|DBA|DBC|DAG|DAI|DAJ|DAK|DAQ|DCF|DCG|DDE|DDF|DDG|DAA|Z[A-Z]{2})';
    for (const targetCode of ['DCS', 'DAC', 'DCT', 'DBB', 'DAA']) {
      const re = new RegExp(`${targetCode}([^\\r\\n]*?)(?=${knownCodes}|$)`);
      const m = text.match(re);
      if (m && m[1] && m[1].trim()) {
        fields[targetCode] = m[1].trim();
      }
    }
  }

  let lastName = (fields.DCS || '').replace(/,+$/, '').trim();
  let firstName = (fields.DAC || fields.DCT || '').replace(/,+$/, '').trim();
  if (firstName && firstName.includes(',')) {
    firstName = firstName.split(',')[0].trim();
  }

  // Legacy AAMVA v1 DAA field ("LAST,FIRST,MIDDLE" or "FIRST MIDDLE LAST")
  if ((!firstName || !lastName) && fields.DAA) {
    const parts = fields.DAA.split(',').map(p => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      if (!lastName) lastName = parts[0];
      if (!firstName) firstName = parts[1];
    } else {
      const ws = fields.DAA.split(/\s+/).filter(Boolean);
      if (ws.length >= 2) {
        if (!firstName) firstName = ws[0];
        if (!lastName) lastName = ws[ws.length - 1];
      }
    }
  }

  const cleanFirst = firstName ? titleCase(firstName.toLowerCase()) : '';
  const cleanLast = lastName ? titleCase(lastName.toLowerCase()) : '';
  const fullName = `${cleanFirst} ${cleanLast}`.trim();
  const dob = formatAamvaDob(fields.DBB || '');

  if (!fullName) return null;
  return { firstName: cleanFirst, lastName: cleanLast, fullName, dob };
}

function CardGuide({ venue, logo }) {
  return (<figure className="kiosk-camera-guide">
                  <div className="kiosk-card-example"><img src="/images/commander/kiosk/scan-example.webp" alt="Example Of A Player Card Held Inside The Camera Guides" /><span className="kiosk-example-venue">{venue}</span><span className="kiosk-example-mark">{logo && <img src={logo} alt="" />}</span></div>
                  <figcaption>Position Your QR Code In The Camera</figcaption>
                </figure>);
}

export default function MembershipKiosk() {
  useEffect(() => { busEmit.sessionStart('commander-kiosk'); }, []);
  const router = useRouter();
  const { clubName, logoUrl } = useClubBranding();

  // Modes: home | checkin_pick | checkin_scan | checkin_name | checkin_phone
  // | scan_join | join_name | join_game | account_scan | account | signup | comps | rewards | success
  const [mode, setMode] = useState('home');
  const [submitting, setSubmitting] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [successMeta, setSuccessMeta] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [staffHeader, setStaffHeader] = useState('');
  const [kioskDeviceToken, setKioskDeviceToken] = useState('');
  const kioskAuthHeaders = useMemo(() => {
    const headers = {};
    if (kioskDeviceToken) headers[DEVICE_CREDENTIAL_HEADER] = kioskDeviceToken;
    if (staffHeader) headers['x-staff-session'] = staffHeader;
    return headers;
  }, [kioskDeviceToken, staffHeader]);
  const announcementHeaders = useMemo(
    () => (Object.keys(kioskAuthHeaders).length > 0 ? kioskAuthHeaders : undefined),
    [kioskAuthHeaders]
  );
  const [staffMissing, setStaffMissing] = useState(false);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [renewQuery, setRenewQuery] = useState(null); // { venueId, planId } when opened via Self-Renewal QR
  const [publicRenewInfo, setPublicRenewInfo] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [origin, setOrigin] = useState('');

  // Join waitlist fields
  const [joinName, setJoinName] = useState('');
  const [joinPhone, setJoinPhone] = useState('');
  const [selectedGames, setSelectedGames] = useState([]);
  const [availableGames, setAvailableGames] = useState([]);
  const [gamesLoading, setGamesLoading] = useState(false);
  const [gamesError, setGamesError] = useState('');

  // QR Scan / Check-In fields
  const [scanQR, setScanQR] = useState('');
  const [scanError, setScanError] = useState('');
  const [noMatchPrompt, setNoMatchPrompt] = useState(null); // { name?, phone? }
  const [checkinIsWaitlisted, setCheckinIsWaitlisted] = useState(true);
  const [checkinName, setCheckinName] = useState('');
  const [checkinPhone, setCheckinPhone] = useState('');

  // Optional Front-Camera QR Scanner (when BarcodeDetector is available)
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanIntervalRef = useRef(null);

  // Web NFC Card Tap-In & ESC/POS Direct Thermal Printer Hardware state
  const [nfcSupported, setNfcSupported] = useState(false);
  const [nfcListening, setNfcListening] = useState(false);
  const stopNfcRef = useRef(null);
  const [printingReceipt, setPrintingReceipt] = useState(false);
  const [printStatus, setPrintStatus] = useState('');
  const printingRef = useRef(false);
  const cameraRequestRef = useRef(0);
  const scanBusyRef = useRef(false);
  const [accountTab, setAccountTab] = useState('Overview');
  const retryCamera = useRef(null);
  const [compScannedCode, setCompScannedCode] = useState(null);
  const [rewardsScannedCode, setRewardsScannedCode] = useState(null);
  const operation = useRef(0);
  const catalogRequest = useRef(0);
  const signupRequests = useRef(new Map());
  const [accountCard, setAccountCard] = useState('');

  // Toast notification state
  const [toast, setToast] = useState(null);
  const autoPrintedMetaRef = useRef(null);

  // Multi-language Kiosk locale (EN / ES / ZH / VI / PT / KO) strictly defaults to 'en'
  const [lang, setLang] = useState('en');
  const [kioskLocale, setKioskLocale] = useState('en');
  const [playerLocale, setPlayerLocale] = useState('en');
  const kioskStrings = useMemo(() => getKioskStrings(kioskLocale), [kioskLocale]);
  const isNonEnKiosk = kioskLocale !== 'en' || playerLocale !== 'en';

  // Driver's License / ID Quick-Fill (AAMVA PDF417) state
  const [idQuickFillOpen, setIdQuickFillOpen] = useState(false);
  const [idRawInput, setIdRawInput] = useState('');
  const [idDob, setIdDob] = useState('');
  const [homeTournaments, setHomeTournaments] = useState([]);
  const [venueWaiverConfig, setVenueWaiverConfig] = useState({ requiredVersion: '', bylawsText: '' });
  const [waiverPrompt, setWaiverPrompt] = useState(null);

  useEffect(() => {
    if (!venueId) return undefined;
    let cancelled = false;
    const headers = staffHeader ? { 'x-staff-session': staffHeader } : {};
    Promise.resolve(
      commanderFetch(`/api/commander/settings?venue_id=${encodeURIComponent(venueId)}`, { headers })
    )
      .then((res) => (res && res.ok && typeof res.json === 'function' ? res.json().catch(() => null) : null))
      .then((json) => {
        if (cancelled || !json?.success) return;
        const cfg = apiData(json);
        setVenueWaiverConfig({
          requiredVersion: String(cfg?.required_waiver_version || '').trim(),
          bylawsText: String(cfg?.club_bylaws_text || ''),
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [venueId, staffHeader]);

  const [kioskDocHidden, setKioskDocHidden] = useState(false);
  const [kioskRealtimeLive, setKioskRealtimeLive] = useState(false);
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const syncVisibility = () => setKioskDocHidden(Boolean(document.hidden));
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => document.removeEventListener('visibilitychange', syncVisibility);
  }, []);
  const homeTournamentPollMs = computeAdaptivePollIntervalMs({
    baseMs: 30000,
    realtimeConnected: kioskRealtimeLive,
    hidden: kioskDocHidden,
  });

  const loadHomeTournamentsRef = useRef(null);
  useEffect(() => {
    if (!venueId || mode !== 'home') return undefined;
    let cancelled = false;
    const controller = new AbortController();
    const loadHomeTournaments = async () => {
      try {
        const res = await Promise.resolve(
          commanderFetch(`/api/commander/tournaments?venue_id=${encodeURIComponent(venueId)}`, {
            headers: kioskAuthHeaders,
            signal: controller.signal,
          })
        ).catch(() => null);
        if (!res || !res.ok || typeof res.json !== 'function' || cancelled) return;
        const json = await res.json().catch(() => null);
        if (!json?.success || cancelled) return;
        const payload = apiData(json);
        const list = Array.isArray(json.data) ? json.data : asArray(payload.tournaments);
        const active = list.filter((item) =>
          ['scheduled', 'registering', 'registration', 'running', 'paused', 'break', 'final_table', 'hand_for_hand'].includes(item?.status)
        ).slice(0, 4);
        setHomeTournaments(active);
      } catch { /* non-fatal on attract screen */ }
    };
    loadHomeTournamentsRef.current = loadHomeTournaments;
    loadHomeTournaments();
    return () => {
      cancelled = true;
      loadHomeTournamentsRef.current = null;
      controller.abort();
    };
  }, [venueId, kioskAuthHeaders, mode]);

  useEffect(() => {
    if (!venueId || mode !== 'home') return undefined;
    const timer = setInterval(() => {
      loadHomeTournamentsRef.current?.();
    }, homeTournamentPollMs);
    return () => clearInterval(timer);
  }, [venueId, mode, homeTournamentPollMs]);

  useEffect(() => {
    if (typeof window !== 'undefined') setOrigin(window.location.origin);
    // Keep walk-up attract screen strictly defaulted to 'en' on initial mount
    setLang('en');
    setKioskLocale('en');
    setPlayerLocale('en');
    setNfcSupported(isWebNfcSupported());
    import('../../src/lib/commander/escposPrinter')
      .then((m) => m.tryReconnectThermalPrinter())
      .catch((err) => console.warn('[kiosk printer]', err?.message));
    return () => {
      if (stopNfcRef.current) {
        try { stopNfcRef.current(); } catch { /* ignore */ }
        stopNfcRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  // Load paired kiosk device credential (or bootstrap from a one-time staff
  // setup session, minting a kiosk device credential and scrubbing staff tokens
  // when locked) synchronously before browser paint.
  const bootstrapKioskSession = (state) => {
    const params = new URLSearchParams(window.location.search);
    const requestedLock = params.get('lock') === '1';

    // Club JAQK 24/7 shared sample sandbox (`demo@clubjaqk.com`): allow full
    // interactive kiosk exploration without locking the browser into walk-up
    // kiosk confinement or scrubbing the visitor's active sample staff session.
    if (!requestedLock && isClubJaqkDemoBrowserSession(window.localStorage)) {
      releaseDemoKioskAndDeviceLocks(window.localStorage, window.sessionStorage);
      const demoStaffStr = getStaffSession();
      const demoStaff = demoStaffStr ? JSON.parse(demoStaffStr) : {};
      if (demoStaff.venue_name) setVenueName(demoStaff.venue_name);
      setVenueId(demoStaff.venue_id || 1996);
      setStaffHeader(demoStaffStr);
      setKioskDeviceToken('');
      setStaffMissing(false);
      return;
    }
    if (
      !requestedLock
      && (/[?&]demo=jaqk(?:&|$)/i.test(window.location.search) || Boolean(window.sessionStorage?.getItem('jaqk_dl')))
    ) {
      releaseDemoKioskAndDeviceLocks(window.localStorage, window.sessionStorage);
      setStaffMissing(false);
      return 'jaqk_demo_pending';
    }

    const storedLock = window.localStorage.getItem('commander_kiosk_locked') === '1';
    const existingDevice = readStoredKioskCredential();

    if (existingDevice?.token && existingDevice?.venueId) {
      if (existingDevice.venueName) setVenueName(existingDevice.venueName);
      setVenueId(existingDevice.venueId);
      setKioskDeviceToken(existingDevice.token);
      window.localStorage.setItem(KIOSK_DEVICE_TOKEN_KEY, existingDevice.token);
      window.localStorage.setItem('commander_kiosk_locked', '1');
      scrubStaffStorageForLockedKiosk();
      setStaffHeader('');
      setStaffMissing(false);
      return;
    }

    const staffStr = getStaffSession();
    if (!staffStr) {
      setStaffMissing(true);
      return;
    }
    const staffData = JSON.parse(staffStr);
    if (staffData.venue_name) setVenueName(staffData.venue_name);
    if (!staffData.venue_id) {
      setStaffMissing(true);
      return;
    }
    setVenueId(staffData.venue_id);
    try {
      window.localStorage.setItem(
        KIOSK_VENUE_META_KEY,
        JSON.stringify({ venue_id: staffData.venue_id, venue_name: staffData.venue_name || '' })
      );
    } catch { /* ignore */ }
    const existingForVenue = getDeviceCredential(staffData.venue_id, null);
    if (existingForVenue) {
      setKioskDeviceToken(existingForVenue);
      window.localStorage.setItem(KIOSK_DEVICE_TOKEN_KEY, existingForVenue);
      window.localStorage.setItem('commander_kiosk_locked', '1');
      scrubStaffStorageForLockedKiosk();
      setStaffHeader('');
      return;
    }
    setStaffHeader(staffStr);
    if (requestedLock || storedLock) {
      try {
        for (let i = window.localStorage.length - 1; i >= 0; i -= 1) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith('commander_offline_qr_cache_v1_')) {
            window.localStorage.removeItem(k);
          }
        }
      } catch { /* ignore */ }
    }
    pairDevice({
      venueId: staffData.venue_id,
      tableNumber: null,
      staffSession: staffStr,
      kind: 'kiosk',
    }).then((paired) => {
      if (state.cancelled || !paired) return;
      const minted = getDeviceCredential(staffData.venue_id, null);
      if (!minted) return;
      try {
        window.localStorage.setItem(KIOSK_DEVICE_TOKEN_KEY, minted);
        window.localStorage.setItem('commander_kiosk_locked', '1');
      } catch { /* ignore */ }
      setKioskDeviceToken(minted);
      setKioskLocked(true);
      scrubStaffStorageForLockedKiosk();
      setStaffHeader('');
    }).catch(() => {});
  };

  useIsomorphicLayoutEffect(() => {
    setLang(getCommanderLang());
    const state = { cancelled: false };
    let holdLoadingForJaqkDemo = false;
    try {
      holdLoadingForJaqkDemo = bootstrapKioskSession(state) === 'jaqk_demo_pending';
    } catch (e) {
      console.warn('[kiosk.js]', e);
      setStaffMissing(true);
    } finally {
      if (!holdLoadingForJaqkDemo) {
        setSessionChecked(true);
      }
    }
    return () => { state.cancelled = true; };
  }, []);

  useWakeLock();
  const [kioskLocked, setKioskLocked] = useState(false);
  const [lobbyCheckInMode, setLobbyCheckInMode] = useState(false);
  // ?lock=0 on a locked kiosk asks for the Kiosk Exit PIN (Settings) before it
  // unlocks; it used to unlock for anyone who edited the address (D-8).
  const [unlockPrompt, setUnlockPrompt] = useState(false);
  const [unlockPin, setUnlockPin] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const tryUnlock = useCallback(async (pin) => {
    setUnlockBusy(true);
    setUnlockError('');
    try {
      const res = await commanderFetch('/api/commander/settings/kiosk-exit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...kioskAuthHeaders },
        body: JSON.stringify({ pin: pin || '' }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success) {
        window.localStorage.removeItem('commander_kiosk_locked');
        setKioskLocked(false);
        setUnlockPrompt(false);
        setUnlockPin('');
        return true;
      }
      setUnlockPrompt(true);
      if (pin) setUnlockError(typeof json.error === 'string' ? json.error : 'Incorrect Kiosk Exit PIN');
      return false;
    } catch {
      setUnlockError('Could Not Check The PIN - Try Again');
      return false;
    } finally {
      setUnlockBusy(false);
    }
  }, [kioskAuthHeaders]);
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('lock') !== '1' && isClubJaqkDemoBrowserSession(window.localStorage)) {
        releaseDemoKioskAndDeviceLocks(window.localStorage, window.sessionStorage);
        setKioskLocked(false);
        if (params.get('mode') === 'lobby_checkin') {
          setLobbyCheckInMode(true);
          setMode('checkin_scan');
        }
        if (params.get('mode') === 'renew') {
          setRenewQuery({ venueId: params.get('venue') || '', planId: params.get('plan') || '' });
        }
        return;
      }
      const hasActiveDeviceToken = Boolean(
        kioskDeviceToken
        || window.localStorage.getItem(KIOSK_DEVICE_TOKEN_KEY)
        || readStoredKioskCredential()?.token
      );
      if (params.get('lock') === '1') window.localStorage.setItem('commander_kiosk_locked', '1');
      if (hasActiveDeviceToken && params.get('lock') !== '0') {
        window.localStorage.setItem('commander_kiosk_locked', '1');
      }
      if (params.get('mode') === 'lobby_checkin') {
        setLobbyCheckInMode(true);
        setMode('checkin_scan');
      }
      const locked = window.localStorage.getItem('commander_kiosk_locked') === '1';
      setKioskLocked(locked);
      if (locked && hasActiveDeviceToken) {
        scrubStaffStorageForLockedKiosk();
        setStaffHeader('');
      }
      if (params.get('lock') === '0' && locked) tryUnlock('');
      if (params.get('mode') === 'renew') {
        const qVenue = params.get('venue') || '';
        const qPlan = params.get('plan') || '';
        setRenewQuery({ venueId: qVenue, planId: qPlan });
      }
    } catch {
      setKioskLocked(false);
    }
  }, [tryUnlock, kioskDeviceToken]);

  // Honor ?mode=renew on paired kiosks by opening member card lookup immediately,
  // and on player phones (no staff session) by loading public room/plan guidance.
  useEffect(() => {
    if (!sessionChecked || !renewQuery) return;
    if (!staffMissing) {
      setMode((cur) => (cur === 'home' ? 'account_scan' : cur));
      return;
    }
    const cleanVenue = /^[1-9]\d{0,15}$/.test(String(renewQuery.venueId || '')) ? renewQuery.venueId : '';
    if (!cleanVenue) return;
    let cancelled = false;
    fetch(`/api/commander/public/venue-offerings?venue_id=${encodeURIComponent(cleanVenue)}`)
      .then((r) => r.json().catch(() => ({})))
      .then((json) => {
        if (cancelled || !json?.success || !json.data) return;
        setPublicRenewInfo(json.data);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [sessionChecked, staffMissing, renewQuery]);

  const stopCamera = useCallback(() => {
    cameraRequestRef.current += 1;
    scanBusyRef.current = false;
    if (scanIntervalRef.current) {
      clearInterval(scanIntervalRef.current);
      scanIntervalRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  const stopNfc = useCallback(() => {
    if (stopNfcRef.current) {
      try { stopNfcRef.current(); } catch { /* ignore */ }
      stopNfcRef.current = null;
    }
    setNfcListening(false);
  }, []);

  const reset = useCallback(() => {
    operation.current++;
    catalogRequest.current++;
    signupRequests.current.clear();
    retryCamera.current = null;
    autoPrintedMetaRef.current = null;
    setCompScannedCode(null);
    setAccountTab('Overview');
    setToast(null);
    setSubmitting(false);
    stopCamera();
    stopNfc();
    setMode('home');
    setSuccessMsg('');
    setSuccessMeta(null);

    setJoinName('');
    setJoinPhone('');
    setSelectedGames([]);
    setScanQR('');
    setScanError('');
    setNoMatchPrompt(null);
    setCheckinIsWaitlisted(true);
    setCheckinName('');
    setCheckinPhone('');
    setAccountCard('');
    setPrintStatus('');

    setIdQuickFillOpen(false);
    setIdRawInput('');
    setIdDob('');
    setWaiverPrompt(null);
    setKioskLocale('en');
    setLang(setCommanderLang('en'));
  }, [stopCamera, stopNfc]);

  // 45-second inactivity PII auto-reset across ALL non-home interactive screens (+ 12s on success)
  useIdlePrivacyClear({
    enabled: mode !== 'home' && mode !== 'success',
    timeoutMs: IDLE_RESET_MS,
    onIdleClear: reset,
  });

  useEffect(() => {
    if (mode !== 'success') return undefined;
    const timer = setTimeout(reset, SUCCESS_RESET_MS);
    return () => clearTimeout(timer);
  }, [mode, reset]);

  // Clear private screens even when the browser freezes its idle timer.
  useEffect(() => {
    const hide = () => { if (document.hidden) reset(); };
    window.addEventListener('pagehide', reset);
    document.addEventListener('visibilitychange', hide);
    return () => {
      operation.current++;
      window.removeEventListener('pagehide', reset);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [reset]);

  // Fetch spreadable games: merge venue game-types + live cash tables + existing waitlist
  const fetchGames = useCallback(async () => {
    if (!venueId) return;
    const request = ++catalogRequest.current;
    setGamesLoading(true);
    setGamesError('');
    try {
      const headers = kioskAuthHeaders;
      const [gtRes, tblRes, wlRes] = await Promise.all([
        commanderFetch(`/api/commander/game-types?venue_id=${venueId}`, { headers }).catch(() => null),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, { headers }).catch(() => null),
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}&include_all_active=1&include_closed_games=1`, { headers }).catch(() => null)
      ]);

      const [gtJson, tblJson, wlJson] = await Promise.all([
        gtRes && gtRes.ok ? gtRes.json().catch(() => ({})) : Promise.resolve({}),
        tblRes && tblRes.ok ? tblRes.json().catch(() => ({})) : Promise.resolve({}),
        wlRes && wlRes.ok ? wlRes.json().catch(() => ({})) : Promise.resolve({})
      ]);

      if (request !== catalogRequest.current) return;
      if (!wlRes?.ok || !wlJson?.success) {
        setAvailableGames([]);
        setSelectedGames([]);
        setGamesError('Could Not Load Available Games. Tap Retry.');
        setGamesLoading(false);
        return;
      }

      const closed = new Set(asArray(wlJson.closed_game_keys).map(key => waitlistGameKey(key[0], key[1])));
      const merged = new Map();
      const upsertGame = (gameType, stakes, patch = {}) => {
        const gCode = String(gameType || '').trim().toUpperCase();
        const sClean = formatStakesLabel(stakes);
        if (!gCode) return;
        const key = waitlistGameKey(gCode, sClean);
        if (closed.has(key)) return;
        const existing = merged.get(key) || {
          game_type: gCode,
          stakes: sClean || '',
          label: sClean ? `${sClean} ${gCode}` : gCode,
          running_tables: 0,
          waiting_count: 0
        };
        merged.set(key, {
          ...existing,
          displayName: patch.displayName || existing.displayName || gCode,
          running_tables: existing.running_tables + (patch.running_tables || 0),
          waiting_count: existing.waiting_count + (patch.waiting_count || 0)
        });
      };

      // 1. Live cash tables (in_use or reserved)
      const tablesArr = Array.isArray(tblJson?.data)
        ? tblJson.data
        : asArray(apiData(tblJson).tables);
      const wlArr = asArray(wlJson?.data);
      const cashProjection = cashWaitlistProjection({tables:tablesArr,games:asArray(wlJson?.cash_games),waitlist:wlArr,gameTypes:asArray(wlJson.game_types)});
      for (const label of cashProjection.gameTypes) {
        const { gameType, stakes } = parseGameLabel(label);
        upsertGame(gameType, stakes);
      }
      cashProjection.tables
        .filter(t => t && t.mode === 'cash' && ['in_use', 'reserved'].includes(t.status))
        .forEach(t => {
          const liveGame = Array.isArray(t.commander_games)
            ? t.commander_games.find(g => g && g.status !== 'closed' && isCashGame(g,t))
            : null;
          const gt = liveGame?.game_type || t.game_type;
          const st = liveGame?.stakes || t.stakes;
          if (gt) upsertGame(gt, st, { running_tables: 1 });
        });

      // 2. Configured venue game-types catalog (so empty waitlists still show spreadable games!)
      const gameTypesArr = asArray(gtJson?.data);
      gameTypesArr
        .filter(gt => gt && gt.is_active !== false && !cashProjection.excludedGameKeys.includes(waitlistGameKey(gt.short_code || gt.name,gt.stakes)))
        .forEach(gt => {
          upsertGame(gt.short_code || gt.name, gt.stakes, { displayName: gt.name });
        });

      // 3. Existing waitlist entries (counts waiting players per game+stakes)
      cashProjection.waitlist
        .filter(e => e && e.status === 'waiting')
        .forEach(e => {
          upsertGame(e.game_type, e.stakes, { waiting_count: 1 });
        });

      setAvailableGames(Array.from(merged.values()));
      setSelectedGames(previous => previous.filter(game => merged.has(waitlistGameKey(game.game_type, game.stakes))));
    } catch (e) {
      if (request !== catalogRequest.current) return;
      console.warn('[kiosk.js]', e);
      setGamesError('Could Not Load Available Games. Tap Retry.');
    } finally {
      if (request === catalogRequest.current) setGamesLoading(false);
    }
  }, [venueId, kioskAuthHeaders]);

  const kioskSyncState = useCommanderSync(venueId, () => { fetchGames(); }, { entities: ['waitlist', 'games', 'tables'] });
  useEffect(() => {
    const nextLive = Boolean(kioskSyncState?.isLive);
    setKioskRealtimeLive((prev) => (prev === nextLive ? prev : nextLive));
  }, [kioskSyncState?.isLive]);

  // Helper: Check in matching waitlist entries for a member (returns matched game labels)
  const checkInMatchingWaitlist = async (memberName, memberPhone, playerId) => {
    const request = operation.current;
    try {
      const res = await commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, {
        headers: kioskAuthHeaders
      });
      if (!res.ok) return [];
      const json = await res.json().catch(() => ({}));
      const list = asArray(json?.data);
      const normName = String(memberName || '').toLowerCase().trim();
      const normPhone = String(memberPhone || '').replace(/\D/g, '').slice(-10);
      const matches = list.filter(w => {
        if (w.status !== 'waiting' && w.status !== 'called') return false;
        if (w.checked_in_at) return false;
        const wName = String(w.player_name || '').toLowerCase().trim();
        const wPhone = String(w.player_phone || '').replace(/\D/g, '').slice(-10);
        if (playerId && w.player_id) return playerId === w.player_id;
        if (normName && wName && normName !== wName) return false;
        if (normPhone.length >= 7 && wPhone) return normPhone === wPhone;
        if (normName && wName && wName === normName) return true;
        return false;
      });
      const checkedGames = [];
      for (const entry of matches) {
        if (request !== operation.current) return [];
        const patchRes = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', ...kioskAuthHeaders },
          body: JSON.stringify({ checked_in_at: new Date().toISOString(), preferred_locale: kioskLocale })
        });
        if (patchRes.ok) {
          checkedGames.push(`${formatStakesLabel(entry.stakes)} ${String(entry.game_type || '').toUpperCase()}`.trim());
        }
      }
      if (checkedGames.length > 0) broadcastChange('waitlist');
      return checkedGames;
    } catch {
      return [];
    }
  };

  // Helper: Persist real member check-in via POST /api/commander/members/checkin
  const recordMemberCheckIn = async (memberId) => {
    const res = await commanderFetch('/api/commander/members/checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...kioskAuthHeaders },
      body: JSON.stringify({ member_id: memberId, preferred_locale: kioskLocale })
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.success) {
      return { ok: false, error: extractErrorMsg(json, 'Check-In Failed. Please See Front Desk.') };
    }
    broadcastChange('members');
    return { ok: true, data: apiData(json) };
  };

  // Start 1-tap Web NFC reader scan (Android Chrome / supported NFC terminals)
  const startNfcTap = (onDetected) => {
    setScanError('');
    if (!isWebNfcSupported()) {
      setScanError('NFC Card Reading Is Not Supported On This Device. Use QR Scanner Or Enter Card Number.');
      return;
    }
    stopCamera();
    stopNfc();
    setNfcListening(true);
    stopNfcRef.current = startNfcScan(
      (code) => {
        stopNfc();
        const normalized = parseCardPayload(code);
        if (normalized) {
          setScanQR(normalized);
          onDetected(normalized);
        }
      },
      (err) => {
        setNfcListening(false);
        const errMsg = err?.message || 'NFC Scan Failed. Hold Card Steady And Try Again.';
        setScanError(errMsg);
        setToast({ type: 'error', text: errMsg });
      }
    );
  };

  const buildKioskReceiptHtml = (receiptPayload, renderLogoHtml = () => '') => {
    if (typeof window === 'undefined') return false;
    const rowsHtml = (receiptPayload.lines || [])
      .map((item) => {
        if (typeof item === 'object' && item !== null) {
          return `<div class="row"><span>${escapeHtml(item.label || '')}</span><strong>${escapeHtml(item.value || '')}</strong></div>`;
        }
        return `<div class="line">${escapeHtml(item)}</div>`;
      })
      .join('');
    const html = `<!DOCTYPE html>
<html>
<head>
  <title>${escapeHtml(receiptPayload.title || 'Kiosk Receipt')}</title>
  <style>
    body { font-family: 'Courier New', Courier, monospace; width: 300px; margin: 12px auto; color: #111; font-size: 13px; }
    h1 { font-size: 16px; text-align: center; margin: 0 0 4px; }
    h2 { font-size: 13px; text-align: center; margin: 0 0 10px; border-bottom: 2px solid #111; padding-bottom: 6px; }
    .row { display: flex; justify-content: space-between; margin: 4px 0; }
    .line { margin: 4px 0; }
    .total { border-top: 1px dashed #111; margin-top: 8px; padding-top: 6px; font-weight: 700; display: flex; justify-content: space-between; font-size: 14px; }
    .footer { text-align: center; margin-top: 12px; border-top: 1px dashed #111; padding-top: 8px; font-size: 11px; }
    @media print { body { margin: 0; } }
  </style>
</head>
<body>
  ${renderLogoHtml(receiptPayload.venueLogoUrl)}
  <h1>${escapeHtml(receiptPayload.venueName || 'Club Commander Poker Room')}</h1>
  <h2>${escapeHtml(receiptPayload.title || 'Kiosk Receipt')}</h2>
  ${rowsHtml}
  ${receiptPayload.total ? `<div class="total"><span>TOTAL</span><span>${escapeHtml(receiptPayload.total)}</span></div>` : ''}
  <div class="footer">${escapeHtml(receiptPayload.footer || 'Thank You For Playing')}</div>
</body>
</html>`;
    return html;
  };

  const handlePrintKioskReceipt = async () => {
    if (printingRef.current) return;
    printingRef.current = true;
    setPrintingReceipt(true);
    setPrintStatus('Sending Your Receipt To The Printer...');
    try {
      const stamp = new Date();
      const venueTitle = venueName || (clubName && clubName !== 'Poker Room' ? clubName : 'Club Commander Poker Room');
      const receiptTitle = successMeta?.receiptTitle || (
        successMeta?.position ? 'Waitlist Ticket' : 'Member Check-In Receipt'
      );
      const lines = [
        { label: 'Player', value: successMeta?.playerName || 'Player' },
        { label: 'Date', value: stamp.toLocaleDateString('en-US') },
        { label: 'Time', value: stamp.toLocaleTimeString('en-US') },
      ];
      if (successMeta?.gamesLabel) {
        lines.push({ label: 'Games', value: successMeta.gamesLabel });
      }
      if (successMeta?.position) {
        lines.push({ label: 'Queue Position', value: `#${successMeta.position}` });
      }
      if (successMeta?.estimatedWait) {
        lines.push({ label: 'Est Wait', value: `${successMeta.estimatedWait} Min` });
      }
      const receiptPayload = {
        venueName: venueTitle,
        venueLogoUrl: logoUrl,
        title: receiptTitle,
        lines,
        total: successMeta?.amountPaid ? `$${Number(successMeta.amountPaid).toFixed(2)}` : '',
        footer: 'Smarter.Poker Club Commander Kiosk',
      };

      const { autoPrintReceipt, receiptLogoHtml } = await import('../../src/lib/commander/receiptTemplates');
      const result = await autoPrintReceipt({ html: buildKioskReceiptHtml(receiptPayload, receiptLogoHtml), thermalReceipts: [receiptPayload], title: receiptTitle, forceDirect: true });
      setPrintStatus(result.printed
        ? (result.method === 'browser' ? 'Receipt Sent To Browser Print Service' : 'Receipt Sent To Thermal Printer')
        : 'Receipt Could Not Print. Please See The Desk.');
    } catch (err) {
      console.warn('[kiosk receipt]', err);
      setPrintStatus('Receipt Could Not Print. Please See The Desk.');
    } finally {
      printingRef.current = false;
      setPrintingReceipt(false);
    }
  };

  // Standard Auto-Print: print receipt automatically whenever a kiosk action succeeds
  useEffect(() => {
    if (!successMeta || autoPrintedMetaRef.current === successMeta) return;
    autoPrintedMetaRef.current = successMeta;
    handlePrintKioskReceipt();
  }, [successMeta]);

  // Start optional camera QR scanner for scan modes (native BarcodeDetector + lazy zxing-wasm fallback)
  const startCameraScan = async (onDetected) => {
    retryCamera.current = onDetected;
    setScanError('');
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setScanError('Camera QR Scanner Is Unavailable On This Device. Use USB Scanner Or Type Card Number.');
      return;
    }
    stopCamera();
    const requestId = cameraRequestRef.current;
    setCameraActive(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }
      });
      if (requestId !== cameraRequestRef.current) { stream.getTracks().forEach(track => track.stop()); return; }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      const [{ ensureQrFallbackInstalled }, { decodeQrFromSource }] = await Promise.all([
        import('../../src/lib/commander/registerQrFallback'),
        import('../../src/lib/commander/qrDecode'),
      ]);
      if (requestId !== cameraRequestRef.current) return;
      ensureQrFallbackInstalled();
      scanIntervalRef.current = setInterval(async () => {
        if (!streamRef.current || scanBusyRef.current) return;
        if (videoRef.current && videoRef.current.srcObject !== streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          videoRef.current.play().catch(() => {});
        }
        if (!videoRef.current || videoRef.current.readyState < 2) return;
        try {
          scanBusyRef.current = true;
          const decoded = await decodeQrFromSource(videoRef.current);
          if (requestId !== cameraRequestRef.current) return;
          if (decoded?.ok && decoded.value) {
            stopCamera();
            setScanQR(decoded.value);
            onDetected(decoded.value);
          }
        } catch { /* a blurred frame is retried while this scan remains active */ }
        finally { scanBusyRef.current = false; }
      }, 220);
    } catch {
      if (requestId !== cameraRequestRef.current) return;
      stopCamera();
      setScanError('Camera Access Denied. Please Use Scanner Or Type Card Number.');
    }
  };

  // Standalone Bluetooth / USB hardware-wedge scanner support + focus-proof <35ms HID burst listener on Kiosk
  const kioskWedgeHandlerRef = useRef(null);
  const lastHidScanRef = useRef({ code: '', at: 0 });
  useEffect(() => {
    if (!venueId) return undefined;
    let cancelled = false;
    let detachLegacy = () => {};
    let detachFocusProofHid = () => {};
    let hidModule = null;
    const dispatchScan = (rawCode) => {
      const code = String(rawCode || '').trim();
      if (!code) return;
      const now = Date.now();
      if (lastHidScanRef.current.code === code && now - lastHidScanRef.current.at < 450) return;
      lastHidScanRef.current = { code, at: now };
      kioskWedgeHandlerRef.current?.(code);
    };
    Promise.all([
      import('../../src/lib/commander/hardwareWedge'),
      import('../../src/lib/commander/hidScannerWedge'),
    ])
      .then(([hw, hid]) => {
        if (cancelled) return;
        hidModule = hid;
        detachLegacy = hw.attachWindowHardwareWedge({
          onScan: (parsed) => {
            if (!hw.isMemberCardScan(parsed)) return;
            const code = parsed.code || parsed.raw;
            if (code) dispatchScan(code);
          },
        });
        detachFocusProofHid = hid.attachHidScannerWedge({
          maxIntervalMs: 35,
          onScan: (rawBurst) => {
            const classified = hw.classifyHardwareScan(rawBurst);
            const code = classified?.code || rawBurst;
            dispatchScan(code);
          },
        });
      })
      .catch(() => {});
    const onOnline = () => {
      const flush = hidModule
        ? Promise.resolve(hidModule)
        : import('../../src/lib/commander/hidScannerWedge');
      flush
        .then((hid) =>
          hid.flushOfflineHidOutbox(async (item) => {
            if (item?.code) dispatchScan(item.code);
          }),
        )
        .catch(() => {});
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
    }
    return () => {
      cancelled = true;
      detachLegacy();
      detachFocusProofHid();
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
    };
  }, [venueId]);

  const promptWaiverIfOutdated = (member, rawCode, resumeFn, bypassWaiver = false) => {
    if (bypassWaiver || !member) return false;
    const signedVer = member.signed_waiver_version || member.waiver_version || '';
    if (!requiresWaiverResign(venueWaiverConfig.requiredVersion, signedVer)) {
      return false;
    }
    setWaiverPrompt({
      member,
      rawCode: rawCode || member.qr_code || '',
      requiredVersion: venueWaiverConfig.requiredVersion,
      bylawsText: venueWaiverConfig.bylawsText,
      resumeFn,
    });
    setMode('waiver_resign');
    return true;
  };

  // ── SCAN CARD: Check In ──
  const handleScanCheckIn = async (overrideCode, bypassWaiver = false) => {
    const rawCode = normalizeScanToken(overrideCode !== undefined ? overrideCode : scanQR);
    if (!rawCode || !venueId) return;
    stopCamera();
    if (!isRealKioskQrScan(rawCode)) {
      setScanError('Please Scan Your Official Club Member QR Card (Sequential Member Numbers Are Disabled On Walk-Up Kiosks).');
      return;
    }
    const request = ++operation.current;
    setSubmitting(true);
    setScanError('');
    try {
      // 1. Look up member without mutating visits yet (so banned/suspended checks + checkin API own the write)
      const res = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...kioskAuthHeaders },
        body: JSON.stringify({ qr_code: rawCode, venue_id: venueId, record_visit: false, allow_member_number: false })
      });
      const json = await res.json().catch(() => ({}));
      if (request !== operation.current) return;
      if (!res.ok || !json.success || !apiData(json).member) {
        setScanError(extractErrorMsg(json, 'Card Not Recognized. Please Try Again Or Search By Name.'));
        return;
      }
      const scanData = apiData(json);
      const member = scanData.member;
      const restrictedErr = checkMemberRestricted(member);
      if (restrictedErr) {
        setScanError(restrictedErr);
        return;
      }
      if (promptWaiverIfOutdated(member, rawCode, () => handleScanCheckIn(rawCode, true), bypassWaiver)) {
        return;
      }

      // 2. Persist real DB check-in via POST /api/commander/members/checkin
      const checkinResult = await recordMemberCheckIn(member.id);
      if (request !== operation.current) return;
      if (!checkinResult.ok) {
        setScanError(checkinResult.error);
        return;
      }

      // 3. Also check in matching waitlist entries
      const fullName = member.name || `${member.first_name || ''} ${member.last_name || ''}`.trim();
      const checkedGames = await checkInMatchingWaitlist(fullName, member.phone, member.user_id);
      if (request !== operation.current) return;
      const activeTable = scanData.active_table_number ?? member.active_table_number ?? null;
      const activeSeat = scanData.active_seat_number ?? member.active_seat_number ?? null;

      setCheckinIsWaitlisted(true);
      setSuccessMeta({
        receiptTitle: 'Member Check-In Receipt',
        playerName: titleCase(member.first_name || fullName || 'Player'),
        fullName: fullName || '',
        memberId: member.id || null,
        userId: member.user_id || null,
        playerId: member.user_id || member.id || null,
        gamesLabel: checkedGames.join(', '),
        milestonesAwarded: asArray(checkinResult.data?.milestones_awarded),
        winbackRedeemed: checkinResult.data?.winback_redeemed || null,
        activeTable,
        activeSeat,
        timeBalanceMinutes: Number(member.time_balance_minutes ?? 0),
        compBalance: Number(member.comp_balance ?? 0),
        rawCode,
      });
      setSuccessMsg(
        checkedGames.length > 0
          ? `${titleCase(member.first_name || fullName || 'Player')} Checked In!\n${checkedGames.join(', ')}`
          : `${titleCase(member.first_name || fullName || 'Player')} Checked In!`
      );
      setMode('success');
    } catch (err) {
      if (request !== operation.current) return;
      console.warn('[kiosk.js]', err);
      setScanError('Scan Failed. Please Try Again.');
    } finally {
      if (request === operation.current) setSubmitting(false);
    }
  };

  // ── CHECK IN BY NAME (waitlist-only exact-name check-in; never enumerates /api/commander/members directory) ──
  const handleNameCheckIn = async () => {
    const q = checkinName.trim();
    if (!q || q.length < 2 || !venueId) return;
    const request = ++operation.current;
    setSubmitting(true);
    setScanError('');
    setNoMatchPrompt(null);
    try {
      const wlRes = await commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, {
        headers: kioskAuthHeaders,
      });
      const wlJson = wlRes.ok ? await wlRes.json().catch(() => ({})) : {};
      if (request !== operation.current) return;
      if (!wlRes.ok || !wlJson.success) {
        setScanError('Check-In Service Temporarily Unavailable. Please See Front Desk.');
        return;
      }

      const qLower = q.toLowerCase();
      const candidateMatches = asArray(wlJson?.data).filter(entry =>
        String(entry.player_name || '').toLowerCase().includes(qLower) &&
        (entry.status === 'waiting' || entry.status === 'called') &&
        !entry.checked_in_at
      );
      const distinctPlayers = new Set(
        candidateMatches.map(e => String(e.player_id || e.player_name || '').trim().toLowerCase()).filter(Boolean)
      );
      if (distinctPlayers.size > 1) {
        setScanError('Multiple Players Match. Scan Your Player Card Or See The Desk.');
        return;
      }
      const exactMatches = candidateMatches.filter(
        entry => String(entry.player_name || '').trim().toLowerCase() === qLower
      );
      if (exactMatches.length === 0) {
        setNoMatchPrompt({ name: q });
        setScanError('No Matching Active Waitlist Entry Found. Scan Your Player Card Or See The Desk.');
        return;
      }

      const wlCheckedGames = [];
      for (const entry of exactMatches) {
        const patchRes = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', ...kioskAuthHeaders },
          body: JSON.stringify({ checked_in_at: new Date().toISOString(), preferred_locale: kioskLocale }),
        });
        if (request !== operation.current) return;
        if (patchRes.ok) {
          wlCheckedGames.push(`${formatStakesLabel(entry.stakes)} ${String(entry.game_type || '').toUpperCase()}`.trim());
        }
      }
      if (wlCheckedGames.length > 0) {
        broadcastChange('waitlist');
        const displayName = exactMatches[0]?.player_name || q;
        setCheckinIsWaitlisted(true);
        setSuccessMeta({
          receiptTitle: 'Member Check-In Receipt',
          playerName: titleCase(displayName),
          fullName: displayName || '',
          memberId: null,
          userId: exactMatches[0]?.player_id || null,
          playerId: exactMatches[0]?.player_id || null,
          gamesLabel: wlCheckedGames.join(', '),
          milestonesAwarded: [],
          winbackRedeemed: null,
        });
        setSuccessMsg(`${titleCase(displayName)} Checked In!\n${wlCheckedGames.join(', ')}`);
        setMode('success');
      } else {
        setNoMatchPrompt({ name: q });
        setScanError('No Matching Active Waitlist Entry Found.');
      }
    } catch (err) {
      if (request !== operation.current) return;
      console.warn('[kiosk.js]', err);
      setScanError('Search Failed. Please Try Again.');
    } finally {
      if (request === operation.current) setSubmitting(false);
    }
  };

  // ── CHECK IN BY PHONE (waitlist-only exact 10-digit check-in; never enumerates /api/commander/members directory) ──
  const handlePhoneCheckIn = async () => {
    const q = checkinPhone.replace(/\D/g, '');
    if (!q || q.length < 10 || !venueId) {
      if (q && venueId) {
        setScanError('Enter Your Full 10-Digit Phone Number Or Scan Your Player QR Card.');
        setNoMatchPrompt({ phone: checkinPhone });
      }
      return;
    }
    const request = ++operation.current;
    setSubmitting(true);
    setScanError('');
    setNoMatchPrompt(null);
    try {
      const wlRes = await commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, {
        headers: kioskAuthHeaders,
      });
      const wlJson = wlRes.ok ? await wlRes.json().catch(() => ({})) : {};
      if (request !== operation.current) return;
      if (!wlRes.ok || !wlJson.success) {
        setScanError('Check-In Service Temporarily Unavailable. Please See Front Desk.');
        return;
      }

      const last10 = q.slice(-10);
      const wlMatches = asArray(wlJson?.data).filter(entry => {
        const entryPhone = String(entry.player_phone || '').replace(/\D/g, '').slice(-10);
        return entryPhone && entryPhone === last10 &&
          (entry.status === 'waiting' || entry.status === 'called') &&
          !entry.checked_in_at;
      });
      const distinctPlayers = new Set(
        wlMatches.map(e => String(e.player_id || e.player_name || '').trim().toLowerCase()).filter(Boolean)
      );
      if (distinctPlayers.size > 1) {
        setScanError('Multiple Players Match. Scan Your Player Card Or See The Desk.');
        return;
      }
      if (wlMatches.length === 0) {
        setNoMatchPrompt({ phone: checkinPhone });
        setScanError('No Matching Active Waitlist Entry Found. Scan Your Player Card Or See The Desk.');
        return;
      }

      const wlCheckedGames = [];
      for (const entry of wlMatches) {
        const patchRes = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', ...kioskAuthHeaders },
          body: JSON.stringify({ checked_in_at: new Date().toISOString(), preferred_locale: kioskLocale }),
        });
        if (request !== operation.current) return;
        if (patchRes.ok) {
          wlCheckedGames.push(`${formatStakesLabel(entry.stakes)} ${String(entry.game_type || '').toUpperCase()}`.trim());
        }
      }
      if (wlCheckedGames.length > 0) {
        broadcastChange('waitlist');
        const displayName = wlMatches[0]?.player_name || formatPhone(checkinPhone);
        setCheckinIsWaitlisted(true);
        setSuccessMeta({
          receiptTitle: 'Member Check-In Receipt',
          playerName: titleCase(displayName),
          fullName: displayName || '',
          memberId: null,
          userId: wlMatches[0]?.player_id || null,
          playerId: wlMatches[0]?.player_id || null,
          gamesLabel: wlCheckedGames.join(', '),
          milestonesAwarded: [],
          winbackRedeemed: null,
        });
        setSuccessMsg(`${titleCase(displayName)} Checked In!\n${wlCheckedGames.join(', ')}`);
        setMode('success');
      } else {
        setNoMatchPrompt({ phone: checkinPhone });
        setScanError('No Matching Active Waitlist Entry Found.');
      }
    } catch (err) {
      if (request !== operation.current) return;
      console.warn('[kiosk.js]', err);
      setScanError('Search Failed. Please Try Again.');
    } finally {
      if (request === operation.current) setSubmitting(false);
    }
  };

  // ── SCAN CARD -> JOIN WAITLIST (record_visit: false so cancelling doesn't inflate visits) ──
  const handleScanJoinWaitlist = async (overrideCode, bypassWaiver = false) => {
    const rawCode = normalizeScanToken(overrideCode !== undefined ? overrideCode : scanQR);
    if (!rawCode || !venueId) return;
    stopCamera();
    if (!isRealKioskQrScan(rawCode)) {
      setScanError('Please Scan Your Official Club Member QR Card (Sequential Member Numbers Are Disabled On Walk-Up Kiosks).');
      return;
    }
    const request = ++operation.current;
    setSubmitting(true);
    setScanError('');
    try {
      const res = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...kioskAuthHeaders },
        body: JSON.stringify({ qr_code: rawCode, venue_id: venueId, record_visit: false, allow_member_number: false })
      });
      const json = await res.json().catch(() => ({}));
      if (request !== operation.current) return;
      if (!res.ok || !json.success || !apiData(json).member) {
        setScanError(extractErrorMsg(json, 'Card Not Recognized. Please Enter Your Name Manually.'));
        return;
      }
      const member = apiData(json).member;
      const restrictedErr = checkMemberRestricted(member);
      if (restrictedErr) {
        setScanError(restrictedErr);
        return;
      }
      if (promptWaiverIfOutdated(member, rawCode, () => handleScanJoinWaitlist(rawCode, true), bypassWaiver)) {
        return;
      }
      const memberName = member.name || `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
      setJoinName(memberName);
      setJoinPhone(member.phone ? liveFormatPhone(member.phone) : '');
      fetchGames();
      setMode('join_game');
    } catch (err) {
      if (request !== operation.current) return;
      console.warn('[kiosk.js]', err);
      setScanError('Scan Failed. Please Enter Your Name Manually.');
    } finally {
      if (request === operation.current) setSubmitting(false);
    }
  };

  // ── JOIN WAITLIST: Submit selected games + surface position, wait time, SMS & status QR ──
  const submitJoinWaitlist = async () => {
    if (!joinName.trim() || selectedGames.length === 0 || !venueId) return;
    const request = ++operation.current;
    setSubmitting(true);
    setScanError('');
    try {
      const joined = [];
      const unconfirmed = [];
      let firstCreated = null;
      let lastError = '';
      for (const game of selectedGames) {
        const intent = JSON.stringify([venueId, game.game_type, game.stakes, joinName.trim(), joinPhone.trim()]);
        if (!signupRequests.current.has(intent)) signupRequests.current.set(intent, crypto.randomUUID());
        const res = await commanderFetch('/api/commander/waitlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...kioskAuthHeaders },
          body: JSON.stringify({
            venue_id: venueId,
            game_type: game.game_type,
            stakes: game.stakes,
            player_name: joinName.trim(),
            player_phone: joinPhone.trim() || null,
            client_entry_id: signupRequests.current.get(intent),
            signup_method: 'kiosk',
            preferred_locale: kioskLocale,
          })
        }).catch(() => null);
        const json = await res?.json().catch(() => ({}));
        if (request !== operation.current) return;
        if (res?.ok && json?.success && (apiData(json).entry?.id || apiData(json).id)) {
          joined.push(game.label);
          if (!firstCreated) {
            const payload = apiData(json);
            firstCreated = {
              id: payload.entry?.id || payload.id || null,
              statusToken: payload.status_token || null,
              position: payload.position ?? payload.entry?.position ?? null,
              estimatedWait: payload.estimated_wait ?? payload.entry?.estimated_wait_minutes ?? null,
              smsAlerts: payload.sms_alerts === true
            };
          }
        } else {
          unconfirmed.push(game.label);
          lastError = extractErrorMsg(json, 'Failed To Join Waitlist');
        }
      }
      if (joined.length) {
        const gameList = joined.join(', ');
        setCheckinIsWaitlisted(true);
        setSuccessMeta({
          receiptTitle: 'Waitlist Ticket',
          playerName: titleCase(joinName.trim()),
          gamesLabel: gameList,
          unconfirmed,
          position: firstCreated?.position || null,
          estimatedWait: firstCreated?.estimatedWait || null,
          statusId: firstCreated?.id || null,
          statusToken: firstCreated?.statusToken || null,
          // Only promise texts the room will actually send (QA wave 2 A20).
          smsSent: firstCreated?.smsAlerts === true
        });
        setSuccessMsg(`${titleCase(joinName.trim())} Added To Waitlist!\n${gameList}`);
        setMode('success');
        broadcastChange('waitlist');
      } else {
        setToast({ type: 'error', text: lastError || 'Could Not Join Waitlist. Please Try Again.' });
      }
    } catch (err) {
      if (request !== operation.current) return;
      console.warn('[kiosk.js]', err);
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
    } finally {
      if (request === operation.current) setSubmitting(false);
    }
  };

  // Kiosk rewards view (Phase 4): from Redeem Points, or from Check Balances
  // with the card already scanned there so the player does not scan twice.
  const openRewardsView = (cardCode) => {
    stopCamera();
    setRewardsScannedCode(cardCode ? { code: cardCode, nonce: Date.now() } : null);
    setMode('rewards');
  };

  const handleAccountCard = (code) => {
    stopCamera();
    const normalized = normalizeScanToken(code);
    if (!isRealKioskQrScan(normalized)) {
      setScanError('Please Scan Your Official Club Member QR Card (Sequential Member Numbers Are Disabled On Walk-Up Kiosks).');
      return;
    }
    setScanError('');
    setAccountTab('Overview');
    setAccountCard(normalized);
    setMode('account');
  };


  kioskWedgeHandlerRef.current = (code) => {
    if (submitting || unlockPrompt) return;
    setScanQR(code);
    if (mode === 'account_scan' || mode === 'account') handleAccountCard(code);
    else if (mode === 'comps') { stopCamera(); setCompScannedCode({ code, nonce: Date.now() }); }
    else if (mode === 'rewards') { stopCamera(); setRewardsScannedCode({ code, nonce: Date.now() }); }
    else if (mode === 'scan_join' || mode === 'join_name') { stopCamera(); handleScanJoinWaitlist(code); }
    else if (['checkin_scan', 'checkin_pick', 'home'].includes(mode)) {
      stopCamera(); setMode('checkin_scan'); handleScanCheckIn(code);
    }
  };

  const openScanner = (nextMode, onDetected) => {
    setScanQR(''); setScanError(''); setIdQuickFillOpen(false);
    setMode(nextMode);
    startCameraScan(onDetected);
  };
  const goBack = () => {
    operation.current++;
    setSubmitting(false);
    stopCamera(); stopNfc(); setScanError('');
    if (['checkin_scan', 'checkin_name', 'checkin_phone'].includes(mode)) setMode('checkin_pick');
    else if (mode === 'scan_join' || mode === 'join_game') setMode('join_name');
    else if (mode === 'account' && accountTab !== 'Overview') setAccountTab('Overview');
    else if (mode === 'account') { setAccountCard(''); setMode('account_scan'); }
    else reset();
  };

  const haptic = () => {
    try { if (navigator.vibrate) navigator.vibrate(15); } catch { /* ignore */ }
  };

  const handleLangChange = (nextLang) => {
    haptic();
    const rawLower = String(nextLang || 'en').trim().toLowerCase();
    const nextKioskLocale = rawLower.startsWith('ko') ? 'ko' : normalizeKioskLocale(nextLang);
    setKioskLocale(nextKioskLocale);
    const normalized = normalizePlayerLocale(nextLang);
    setPlayerLocale(normalized);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('commander_kiosk_player_locale', normalized);
      }
    } catch { /* ignore */ }
    setLang(setCommanderLang(normalized));
  };

  const handleApplyAamva = (rawVal, targetField) => {
    const parsed = parseAamva(rawVal !== undefined ? rawVal : idRawInput);
    if (!parsed) {
      setToast({ type: 'error', text: t(lang, 'idParseError', 'Could Not Read ID Barcode. Please Enter Manually.') });
      return false;
    }
    if (targetField === 'checkin') {
      setCheckinName(parsed.fullName);
    } else {
      setJoinName(parsed.fullName);
    }
    setIdDob(parsed.dob || '');
    setIdRawInput('');
    setIdQuickFillOpen(false);
    setToast({
      type: 'success',
      text: parsed.dob
        ? `${t(lang, 'idFilledSuccess', 'ID Details Applied')}: ${parsed.fullName} (${parsed.dob})`
        : `${t(lang, 'idFilledSuccess', 'ID Details Applied')}: ${parsed.fullName}`
    });
    return true;
  };

  const statusQrUrl = successMeta?.statusId && origin
    ? `${origin}/commander/waitlist/status/${successMeta.statusId}${
        successMeta.statusToken
          ? `?k=${encodeURIComponent(successMeta.statusToken)}&lang=${encodeURIComponent(playerLocale)}`
          : `?lang=${encodeURIComponent(playerLocale)}`
      }`
    : '';
  const statusQrImg = useQrImage(statusQrUrl);

  if (!sessionChecked) return (
    <div data-player-kiosk="" style={{ minHeight: 'var(--commander-public-viewport, 100vh)', background: '#040D18', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <SEOHead title="Player Kiosk | Club Commander" description="Self-Service Player Check-In, Waiting List, Balances And Registration." noindex={true} />
      <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" aria-label="Loading Kiosk" />
    </div>
  );

  if (staffMissing && renewQuery) {
    const cleanRenewVenue = /^[1-9]\d{0,15}$/.test(String(renewQuery.venueId || '')) ? renewQuery.venueId : '';
    const matchedPlan = Array.isArray(publicRenewInfo?.membership_plans)
      ? publicRenewInfo.membership_plans.find(
          (p) => String(p.id) === String(renewQuery.planId) || String(p.tier) === String(renewQuery.planId)
        ) || publicRenewInfo.membership_plans[0] || null
      : null;
    return (
      <div data-player-kiosk="" data-kiosk-mode="renew_guide" lang={kioskLocale}>
        <SEOHead title="Membership Renewal | Club Commander" description="Renew Your Poker Room Membership At The Lobby Kiosk Or Front Desk." noindex={true} />
        <main className="kiosk-stage">
          <section className="kiosk-flow kiosk-setup">
            <QrCode className="w-10 h-10 text-[#F2F7FF]" aria-hidden="true" />
            <h2 style={{ fontSize: 22, fontWeight: 800, color: '#F2F7FF', margin: 0 }}>
              {publicRenewInfo?.venue?.name ? `${publicRenewInfo.venue.name} Membership Renewal` : 'Membership Self-Renewal'}
            </h2>
            {matchedPlan && (
              <p style={{ fontSize: 15, fontWeight: 700, color: '#DCE8F5', margin: 0 }}>
                Selected Plan: {matchedPlan.name}
              </p>
            )}
            <p style={{ fontSize: 15, color: '#BDD0E2', maxWidth: 420, margin: 0 }}>
              Scan Your Club Member Card At The Room Lobby Kiosk Or Front Desk To Renew Your Membership And Confirm Auto-Renew.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center', marginTop: 8 }}>
              {cleanRenewVenue && (
                <SatinButton
                  variant="primary"
                  onClick={() => router.push(`/commander/rewards/${encodeURIComponent(cleanRenewVenue)}`)}
                  style={{ minHeight: 48, padding: '10px 22px', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 600 }}
                >
                  Check My Rewards &amp; Status
                </SatinButton>
              )}
              <SatinButton
                variant="secondary"
                onClick={() => router.push('/commander/login')}
                style={{ minHeight: 48, padding: '10px 20px', borderRadius: 8, cursor: 'pointer', fontWeight: 600 }}
              >
                Staff Kiosk Sign-In
              </SatinButton>
            </div>
          </section>
        </main>
      </div>
    );
  }

  if (staffMissing) return (
    <div data-player-kiosk="" data-kiosk-mode="setup" lang={kioskLocale}>
      <SEOHead title="Commander - Kiosk" description="Club Commander Poker Room Kiosk." noindex={true} />
      <main className="kiosk-stage"><section className="kiosk-flow kiosk-setup">
      <h2 className="reference-title setup-exception">Kiosk Setup</h2>
      <span style={{ fontSize: 20, fontWeight: 700 }}>Staff Sign-In Required</span>
      <span style={{ fontSize: 15, color: '#BDD0E2', maxWidth: 360 }}>This Kiosk Must Be Started From A Signed-In Staff Session Before Players Can Check In.</span>
      <SatinButton variant="primary" onClick={() => router.push('/commander/login')} style={{ minHeight: 48, padding: '10px 24px', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 600 }}>Go To Staff Sign-In</SatinButton></section></main>
    </div>
  );

  if (loadError) return (
    <div data-player-kiosk="" style={{ minHeight: 'var(--commander-public-viewport, 100vh)', background: '#040D18', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, color: '#F2F7FF' }}>
      <span style={{ fontSize: 18 }}>{loadError}</span>
      <SatinButton variant="primary" onClick={() => setLoadError(null)} style={{ padding: '8px 20px', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' }}>Dismiss</SatinButton>
    </div>
  );

  const checkInComplete = mode === 'success' && successMeta?.receiptTitle === 'Member Check-In Receipt';
  const displayVenueName = venueName || (clubName && clubName !== 'Poker Room' ? clubName : '');


  return (
    <div data-player-kiosk="" data-kiosk-mode={mode} data-kiosk-locale={kioskLocale} lang={kioskLocale}>
      <style dangerouslySetInnerHTML={{ __html: `
        [data-player-kiosk] button:focus-visible,
        [data-player-kiosk] input:focus-visible,
        [data-player-kiosk] textarea:focus-visible,
        [data-player-kiosk] summary:focus-visible {
          outline: 3px solid #F2F7FF !important;
          outline-offset: 2px !important;
        }
        [data-player-kiosk] .kiosk-back,
        [data-player-kiosk] .kiosk-manual > summary {
          min-height: 48px;
        }
      ` }} />
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="kiosk-live-announcer"
        className="sr-only"
      >
        {isNonEnKiosk ? kioskLocale.toUpperCase() : ''}
      </div>
      {Boolean(kioskLocked && unlockPrompt) && (
        <SatinDialog
          id="kiosk-unlock-pin"
          open={Boolean(kioskLocked && unlockPrompt)}
          onDismiss={() => {
            if (!unlockBusy) {
              setUnlockPrompt(false);
              setUnlockPin('');
              setUnlockError('');
            }
          }}
          disableEscape={unlockBusy}
          label="Unlock Kiosk"
          sheetClassName="w-full max-w-xs p-5 text-center"
        >
          <form
            onSubmit={(e) => { e.preventDefault(); if (unlockPin) tryUnlock(unlockPin); }}
          >
            <p className="text-lg font-bold text-white mb-1">Unlock Kiosk</p>
            <p className="text-sm text-[#BDD0E2] mb-3">Enter The Kiosk Exit PIN Set In Settings</p>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={8}
              value={unlockPin}
              onChange={(e) => setUnlockPin(e.target.value.replace(/\D/g, ''))}
              aria-label="Kiosk Exit PIN"
              className="cmd-input w-full text-center text-xl tracking-widest mb-2"
              autoFocus
            />
            {unlockError && <p className="text-sm text-[#EF4444] mb-2" role="alert">{unlockError}</p>}
            <div className="flex gap-2">
              <SatinButton variant="secondary" type="button" onClick={() => { setUnlockPrompt(false); setUnlockPin(''); setUnlockError(''); }} className="flex-1 h-11 rounded-xl font-semibold">Cancel</SatinButton>
              <SatinButton variant="primary" type="submit" disabled={unlockBusy || unlockPin.length < 4} className="flex-1 h-11 rounded-xl text-white font-semibold disabled:opacity-50">Unlock</SatinButton>
            </div>
          </form>
        </SatinDialog>
      )}
      <SEOHead
        title={displayVenueName ? `${displayVenueName} - Player Kiosk | Club Commander` : 'Player Kiosk | Club Commander'}
        description="Self-Service Player Check-In, Waiting List, Account Balances And Registration."
        noindex={true}
      />
      <main className="kiosk-stage">
        {mode !== 'home' && <header className="kiosk-header"><button type="button" className="cmd-device-key kiosk-back" style={{ minHeight: 48 }} onClick={goBack}><ArrowLeft aria-hidden="true" /> Back</button><div>{displayVenueName || 'Player Kiosk'}</div></header> }

        <div className="kiosk-language" data-testid="kiosk-locale-pill-bar">
          <div
            role="group"
            aria-label="Kiosk Language"
            data-testid="kiosk-language-switcher"
            style={{
              display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap',
              background: '#0A1829', border: '1px solid #445E77',
              borderRadius: '12px', padding: '4px'
            }}
          >
            {[
              ...SUPPORTED_KIOSK_LOCALES,
              ...PLAYER_LOCALE_OPTIONS
                .filter((opt) => !SUPPORTED_KIOSK_LOCALES.some((loc) => loc.code === opt.code))
                .map((opt) => ({ code: opt.code, label: opt.shortLabel })),
            ].map((loc) => {
              const active = kioskLocale === loc.code;
              return (
                <SatinButton
                  variant={active ? 'primary' : 'secondary'}
                  key={loc.code}
                  type="button"
                  data-testid={`kiosk-lang-${loc.code}`}
                  onClick={() => handleLangChange(loc.code)}
                  aria-pressed={active}
                  className="min-h-[44px] px-3"
                  style={{
                    minHeight: 48,
                    minWidth: 48,
                    padding: '8px 12px',
                    borderRadius: '8px',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    border: active ? '1px solid #1054AE' : '1px solid transparent',
                    color: active ? '#FFFFFF' : '#BDD0E2',
                  }}
                >
                  {loc.label}
                </SatinButton>
              );
            })}
          </div>
        </div>

        {scanError.startsWith('Camera Access Denied') && <section className="kiosk-flow kiosk-camera-denied">
          <h2 className="reference-title denied-companion">Camera Access Denied</h2>
          <div role="alert" className="kiosk-denial-message"><strong>Camera Access Denied</strong><p>Please Allow Camera Access In Your Device Settings To Scan Your Player Card.</p></div>
          <div className="kiosk-denial-actions">
            <SatinButton variant="primary" className="companion-face face-retry" onClick={() => startCameraScan(retryCamera.current)}>Retry Camera</SatinButton>
            <SatinButton variant="secondary" className="companion-face face-manual" onClick={() => {
              setScanError('');
              if (mode === 'checkin_scan') setMode('checkin_name');
              else if (mode === 'scan_join') setMode('join_name');
              else requestAnimationFrame(() => document.getElementById(mode === 'comps' ? 'reward-member' : mode === 'rewards' ? 'kiosk-rewards-card' : 'account-card')?.focus());
            }}>Enter Player Details</SatinButton>
          </div>
        </section>}
        {/* ===== HOME ATTRACT SCREEN ===== */}
        {mode === 'home' && (
          <div className="cmd-kiosk-home">
            {/* Room announcements published to TVs, Kiosk & Dealer Tablets (QA wave 2 A23) */}
            {venueId && <RoomAnnouncementBanner venueId={venueId} headers={announcementHeaders} />}
            <section className="kiosk-welcome" aria-labelledby="kiosk-welcome-title">
              {logoUrl && <img src={logoUrl} alt={displayVenueName || 'Club Logo'} className="kiosk-club-logo" />}
              <h1 id="kiosk-welcome-title">
                {playerLocale === 'ko'
                  ? `${tPlayer('kiosk_welcome', 'ko')}${displayVenueName ? ` - ${displayVenueName}` : ''}`
                  : isNonEnKiosk
                    ? kioskStrings.welcomeTitle
                    : `Welcome To ${displayVenueName || 'Your Poker Room'}`}
              </h1>
              <p className="kiosk-tagline">
                {playerLocale === 'ko'
                  ? tPlayer('kiosk_scan_or_phone', 'ko')
                  : isNonEnKiosk
                    ? kioskStrings.welcomeSubtitle
                    : 'Your Seat. Your Game. Your Club.'}
              </p>
              <div className="kiosk-destinations">
                <KioskAction
                  icon="checkin"
                  title={playerLocale === 'ko' ? tPlayer('kiosk_check_in', 'ko') : isNonEnKiosk ? kioskStrings.checkInTab : t(lang, 'checkIn', 'Check In')}
                  detail={isNonEnKiosk && playerLocale !== 'ko' ? kioskStrings.scanQrPrompt : t(playerLocale, 'checkInDetail', 'Scan Your Card And Get Seated')}
                  onClick={() => { haptic(); setScanError(''); setNoMatchPrompt(null); setMode('checkin_pick'); }}
                />
                <KioskAction
                  icon="waiting"
                  title={playerLocale === 'ko' ? tPlayer('kiosk_join_waitlist', 'ko') : isNonEnKiosk ? kioskStrings.joinWaitlistTab : 'Join Waiting List'}
                  detail={isNonEnKiosk && playerLocale !== 'ko' ? kioskStrings.selectGameLabel : t(playerLocale, 'joinWaitlistDetail', 'Choose Your Game')}
                  onClick={() => { haptic(); fetchGames(); setScanError(''); setMode('join_name'); }}
                />
                <KioskAction
                  icon="balances"
                  title={t(playerLocale, 'checkBalances', 'Check Balances')}
                  detail={t(playerLocale, 'checkBalancesDetail', 'Time, Points, Visits And Your Profile')}
                  onClick={() => { haptic(); setAccountCard(''); setMode('account_scan'); }}
                />
                <KioskAction
                  icon="member"
                  title={isNonEnKiosk && playerLocale !== 'ko' ? kioskStrings.newMemberTab : t(playerLocale, 'newMember', 'New Member')}
                  detail={t(playerLocale, 'newMemberDetail', 'Create Your Player Account')}
                  onClick={() => { haptic(); setMode('signup'); }}
                />
                <KioskAction
                  icon="points"
                  title={t(playerLocale, 'redeemPoints', 'Redeem Points')}
                  detail={t(playerLocale, 'redeemPointsDetail', 'Explore Your Available Rewards')}
                  className="kiosk-rewards"
                  onClick={() => { haptic(); setMode('comps'); }}
                />
              </div>
              {homeTournaments.length > 0 && (
                <div className="mt-4 space-y-2 text-left" data-testid="kiosk-home-tournaments">
                  {homeTournaments.map((item) => {
                    const badge = resolveKioskTournamentBadge(item);
                    return (
                      <div
                        key={item.id}
                        className="px-3.5 py-2.5 rounded-xl bg-[#0A1829] border border-[#445E77]/60 flex items-center justify-between gap-2 flex-wrap"
                      >
                        <span className="text-sm font-bold text-[#F2F7FF] truncate">{item.name}</span>
                        <SatinBadge tone={badge.tone} className="min-h-[28px] px-2.5 py-0.5 text-xs font-bold pointer-events-none">
                          {badge.label}
                        </SatinBadge>
                      </div>
                    );
                  })}
                </div>
              )}
              {nfcSupported && (
                <div className="mt-4">
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => {
                      haptic();
                      if (nfcListening) {
                        stopNfc();
                      } else {
                        startNfcTap((val) => handleScanCheckIn(val));
                      }
                    }}
                    className={`w-full py-3.5 px-4 rounded-xl text-sm font-bold border inline-flex items-center justify-center gap-2 transition-colors ${
                      nfcListening
                        ? 'border-[#1054AE] text-[#F2F7FF]'
                        : 'border-[#1054AE]/60 text-[#F2F7FF]'
                    }`}
                  >
                    <Nfc className="w-5 h-5" aria-hidden="true" />
                    {nfcListening ? 'Hold NFC Member Card Near Reader - Tap To Cancel' : '1-Tap NFC Member Check-In'}
                  </SatinButton>
                </div>
              )}
            </section>
          </div>
        )}

        {/* ===== KIOSK COMP REDEMPTION SELF-SERVICE ===== */}
        {mode === 'comps' && (
          <div className="kiosk-flow">
            {isClubJaqkDemoBrowserSession() && (
              <div data-testid="jaqk-sample-card-picker-kiosk-comps" className="mb-3 rounded-xl border border-[#1054AE]/40 bg-[#0A1829] p-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#BDD0E2]">Sample Player Card:</span>
                <div className="flex flex-wrap gap-2">
                  {JAQK_SAMPLE_PLAYER_CARDS.slice(0, 2).map((card) => (
                    <SatinButton
                      key={card.code}
                      variant="secondary"
                      size="sm"
                      onClick={() => setCompScannedCode({ code: card.code, nonce: Date.now() })}
                      className="min-h-[44px] px-3 text-xs font-semibold"
                    >
                      <QrCode className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                      {card.label} ({card.cardNumber})
                    </SatinButton>
                  ))}
                </div>
              </div>
            )}
            <KioskCompRedemptionPanel
              venueId={venueId}
              staffHeader={staffHeader}
              deviceCredential={kioskDeviceToken}
              venueName={displayVenueName}
              venueLogoUrl={logoUrl}
              scannedCode={compScannedCode}
              onOpenRewards={() => openRewardsView(null)}
              lang={lang}
              onBack={reset}
              onStartCamera={startCameraScan}
              cameraActive={cameraActive}
              cameraError={scanError}
              videoRef={videoRef}
              onStopCamera={stopCamera}
            />
          </div>
        )}

        {/* ===== KIOSK REWARDS: ladder, points activity, rewards store vouchers ===== */}
        {mode === 'rewards' && (
          <div className="kiosk-flow">
            {isClubJaqkDemoBrowserSession() && (
              <div data-testid="jaqk-sample-card-picker-kiosk-rewards" className="mb-3 rounded-xl border border-[#1054AE]/40 bg-[#0A1829] p-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#BDD0E2]">Sample Player Card:</span>
                <div className="flex flex-wrap gap-2">
                  {JAQK_SAMPLE_PLAYER_CARDS.slice(0, 2).map((card) => (
                    <SatinButton
                      key={card.code}
                      variant="secondary"
                      size="sm"
                      onClick={() => setRewardsScannedCode({ code: card.code, nonce: Date.now() })}
                      className="min-h-[44px] px-3 text-xs font-semibold"
                    >
                      <QrCode className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                      {card.label} ({card.cardNumber})
                    </SatinButton>
                  ))}
                </div>
              </div>
            )}
            <KioskRewardsPanel
              venueId={venueId}
              staffHeader={staffHeader}
              venueName={displayVenueName}
              venueLogoUrl={logoUrl}
              lang={lang}
              onLangChange={handleLangChange}
              scannedCode={rewardsScannedCode}
              onBack={reset}
              onStartCamera={startCameraScan}
              cameraActive={cameraActive}
              cameraError={scanError}
              videoRef={videoRef}
              onStopCamera={stopCamera}
            />
          </div>
        )}

        {mode === 'signup' && (
          <section className="kiosk-flow kiosk-signup">
            <KioskIcon name="member" className="kiosk-heading-icon" />
            <KioskSelfSignup venueId={venueId} staffHeader={staffHeader} venueName={displayVenueName} locale={playerLocale} onClose={reset} />
          </section>
        )}
        {mode === 'account' && <section className="kiosk-flow kiosk-account"><KioskAccountPanel venueId={venueId} staffHeader={staffHeader} cardToken={accountCard} tab={accountTab} setTab={setAccountTab} onOpenRewards={() => openRewardsView(accountCard)} lang={lang} onFinish={reset} onRescan={() => { setAccountCard(''); setMode('account_scan'); }} /></section>}
        {mode === 'waiver_resign' && waiverPrompt && (
          <section className="kiosk-flow kiosk-waiver">
            <KioskWaiverResignPanel
              venueId={venueId}
              staffHeader={staffHeader}
              member={waiverPrompt.member}
              rawCode={waiverPrompt.rawCode}
              requiredVersion={waiverPrompt.requiredVersion}
              bylawsText={waiverPrompt.bylawsText}
              locale={playerLocale}
              preferredLocale={playerLocale}
              onCancel={reset}
              onSigned={() => {
                const resume = waiverPrompt.resumeFn;
                setWaiverPrompt(null);
                if (typeof resume === 'function') resume();
                else reset();
              }}
            />
          </section>
        )}

        {/* ===== INTERACTIVE MODES ===== */}
        {!['home', 'signup', 'tournaments', 'comps', 'rewards', 'account', 'waiver_resign'].includes(mode) && (
          <section className="kiosk-flow">

            {/* ===== CHECK-IN: 3-Option Picker ===== */}
            {(mode === 'checkin_pick' || checkInComplete) && (
              <div className="w-full max-w-md space-y-5">
                <div className="text-center mb-2">
                  <div className="w-20 h-20 rounded-full bg-[#0C55C0]/20 flex items-center justify-center mx-auto mb-4">
                    <KioskIcon name="checkin" className="w-10 h-10 text-[#F2F7FF]" />
                  </div>
                  <h2 className="reference-title checkin-title text-3xl font-bold text-white mb-2">{isNonEnKiosk ? kioskStrings.checkInTab : t(lang, 'checkIn', 'Check In')}</h2>
                  <p className="text-[#BDD0E2] text-base">{isNonEnKiosk ? kioskStrings.scanQrPrompt : t(lang, 'chooseCheckIn', 'Choose How You Would Like To Check In')}</p>
                </div>

                <SatinButton variant="primary"
                  type="button"
                  disabled={checkInComplete}
                  onClick={() => { haptic(); openScanner('checkin_scan', handleScanCheckIn); }}
                  className="w-full py-6 rounded-2xl border-2 border-[#1054AE] text-[#F2F7FF] text-xl font-semibold active:bg-[#132A42] flex items-center justify-center gap-4"
                >
                  <KioskIcon name="checkin" className="w-7 h-7 text-[#F2F7FF]" />
                  {t(lang, 'scanPlayerCard', 'Scan Player Card')}
                </SatinButton>
                {!checkInComplete && isClubJaqkDemoBrowserSession() && (
                  <div data-testid="jaqk-sample-card-picker-kiosk-pick" className="rounded-xl border border-[#1054AE]/40 bg-[#0A1829] p-3 space-y-2">
                    <p className="text-xs font-bold text-[#BDD0E2] text-center">1-Tap Sample Player Card (No Scanner Needed)</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {JAQK_SAMPLE_PLAYER_CARDS.slice(0, 2).map((card) => (
                        <SatinButton
                          key={card.code}
                          variant="secondary"
                          type="button"
                          onClick={() => { haptic(); setScanQR(card.code); handleScanCheckIn(card.code); }}
                          className="min-h-[44px] px-3 py-2 text-xs font-semibold justify-center"
                        >
                          <QrCode className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                          {card.label} ({card.cardNumber})
                        </SatinButton>
                      ))}
                    </div>
                  </div>
                )}
                <CardGuide venue={displayVenueName} logo={logoUrl} />
                <details className="kiosk-manual"><summary onClick={event => { if (checkInComplete) event.preventDefault(); }}>Enter Player Details</summary>


                <SatinButton variant="primary"
                  type="button"
                  onClick={() => { haptic(); setCheckinName(''); setScanError(''); setNoMatchPrompt(null); setIdQuickFillOpen(false); setMode('checkin_name'); }}
                  className="w-full py-6 rounded-2xl border-2 border-[#1054AE] text-[#F2F7FF] text-xl font-semibold active:bg-[#132A42] flex items-center justify-center gap-4"
                >
                  <Search className="w-7 h-7 text-[#F2F7FF]" />
                  {t(lang, 'searchByName', 'Search By Name')}
                </SatinButton>

                <SatinButton variant="primary"
                  type="button"
                  onClick={() => { haptic(); setCheckinPhone(''); setScanError(''); setNoMatchPrompt(null); setMode('checkin_phone'); }}
                  className="w-full py-6 rounded-2xl border-2 border-[#1054AE] text-[#F2F7FF] text-xl font-semibold active:bg-[#132A42] flex items-center justify-center gap-4"
                >
                  <Phone className="w-7 h-7 text-[#F2F7FF]" />
                  {t(lang, 'searchByPhone', 'Search By Phone')}
                </SatinButton>
              </details>
                {checkInComplete && <div className="kiosk-checkin-result kiosk-readout">
                  <h2 className="kiosk-result-name">{successMsg}</h2>
                  {Boolean(staffHeader) && (successMeta?.memberId || successMeta?.userId || successMeta?.fullName || successMeta?.playerName) && (
                    <div className="my-2.5 flex justify-center" data-testid="kiosk-checkin-league-badges">
                      <MemberLeagueBadges
                        memberId={successMeta?.memberId || undefined}
                        userId={successMeta?.userId || undefined}
                        name={successMeta?.fullName || successMeta?.playerName || undefined}
                        className="justify-center"
                      />
                    </div>
                  )}
                  {(successMeta?.winbackRedeemed?.banner || asArray(successMeta?.milestonesAwarded).length > 0) && (
                    <div
                      role="status"
                      data-testid="kiosk-checkin-reward-banner"
                      className="my-3 p-3 rounded-xl bg-[#0D192E] border border-[#1054AE] text-left space-y-1.5"
                    >
                      {successMeta?.winbackRedeemed?.banner && (
                        <p className="text-sm font-bold text-[#F2F7FF]">
                          {successMeta.winbackRedeemed.banner}
                          {successMeta.winbackRedeemed.offer_title ? ` - ${successMeta.winbackRedeemed.offer_title}` : ''}
                        </p>
                      )}
                      {asArray(successMeta?.milestonesAwarded).map((m, idx) => (
                        <p key={m.idempotency_key || idx} className="text-xs font-semibold text-[#BDD0E2]">
                          {`${m.reason || 'Milestone Bonus'}: +$${Number(m.amount || 0).toFixed(2)} Comps`}
                        </p>
                      ))}
                    </div>
                  )}
                  {successMeta?.activeTable == null && (
                    <div className="my-3 flex justify-center">
                      <SatinButton
                        type="button"
                        variant="primary"
                        size="md"
                        data-testid="kiosk-checkin-join-game-cta"
                        onClick={() => {
                          if (successMeta?.fullName || successMeta?.playerName) {
                            setJoinName(successMeta.fullName || successMeta.playerName);
                          }
                          setMode('join_game');
                        }}
                      >
                        Join A Cash Game Waitlist
                      </SatinButton>
                    </div>
                  )}
                  {lobbyCheckInMode && (
                    <p className="text-xs text-[#9FB3C8] mt-1">
                      Unattended Lobby Check-In Mode Active - Ready For Next Player Scan
                    </p>
                  )}
                  {successMeta?.activeTable != null && (
                    <div
                      data-testid="kiosk-seated-express-actions"
                      className="my-3 p-3.5 rounded-xl bg-[#0D192E] border border-[#1054AE] text-left space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-extrabold text-[#F2F7FF]">
                          Seated At Table {successMeta.activeTable}{successMeta.activeSeat ? ` · Seat ${successMeta.activeSeat}` : ''}
                        </p>
                        {Number(successMeta.timeBalanceMinutes) < 15 && (
                          <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-[#EF4444]/20 border border-[#EF4444]/50 text-[#F2F7FF]">
                            Low Time ({Math.max(0, Number(successMeta.timeBalanceMinutes))}m Left)
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <SatinButton
                          variant="primary"
                          size="sm"
                          onClick={() => {
                            if (successMeta.rawCode) handleAccountCard(successMeta.rawCode);
                          }}
                        >
                          View Session &amp; Add Time
                        </SatinButton>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            if (successMeta.rawCode) setCompScannedCode({ code: successMeta.rawCode, nonce: Date.now() });
                            setMode('comps');
                          }}
                        >
                          Redeem Comps (${Number(successMeta.compBalance || 0).toFixed(2)})
                        </SatinButton>
                      </div>
                    </div>
                  )}
                  {venueId && successMeta?.playerId && (
                    <div className="my-3">
                      <PlayerFreerollProgressPanel
                        mode="kiosk"
                        venueId={venueId}
                        playerId={successMeta.playerId}
                        memberName={successMeta.playerName || ''}
                        staffHeader={staffHeader}
                        venueName={displayVenueName}
                      />
                    </div>
                  )}
                  <p role="status" aria-live="polite">{printingReceipt ? 'Sending Your Receipt To The Printer...' : printStatus}</p>
                  <SatinButton variant="secondary" style={{ minHeight: 48 }} onClick={reset}>Done</SatinButton>
                </div>}
              </div>
            )}

            {/* ===== CHECK-IN: Scan Card ===== */}
            {mode === 'checkin_scan' && (
              <div className="w-full max-w-md space-y-4">
                <div className="text-center mb-2">
                  <div className="w-20 h-20 rounded-full bg-[#0C55C0]/20 flex items-center justify-center mx-auto mb-3">
                    <KioskIcon name="checkin" className="w-10 h-10 text-[#F2F7FF]" />
                  </div>
                  <h2 className={'reference-title ' + (scanError?.includes('Denied') ? 'denied-companion' : 'scan-companion')}>{scanError?.includes('Denied') ? 'Camera Access Denied' : 'Scan Player Card'}</h2>

                </div>

                {cameraActive ? (
                  <div className="kiosk-live-scanner space-y-2">
                    <div className="rounded-xl overflow-hidden border-2 border-[#1054AE] bg-black">
                      <video ref={videoRef} playsInline muted className="w-full aspect-[4/3] object-cover" />
                    </div>
                    <span className="kiosk-focus-corners" aria-hidden="true" /><p>Position Your QR Code In The Camera</p>
                    <SatinButton variant="secondary"
                      type="button"
                      onClick={stopCamera}
                      className="w-full py-3 rounded-xl text-[#BDD0E2] text-sm font-semibold"
                    >
                      Stop Camera
                    </SatinButton>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2">
                    <SatinButton variant="secondary"
                      type="button"
                      onClick={() => startCameraScan((val) => handleScanCheckIn(val))}
                      className="w-full py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#132A42]"
                    >
                      {scanError ? 'Retry Camera' : <CardGuide venue={displayVenueName} logo={logoUrl} />}
                    </SatinButton>
                    {nfcSupported && (
                      <SatinButton variant="primary"
                        type="button"
                        onClick={() => {
                          haptic();
                          if (nfcListening) stopNfc();
                          else startNfcTap((val) => handleScanCheckIn(val));
                        }}
                        className={`w-full py-3 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#132A42] ${
                          nfcListening
                            ? 'border-[#1054AE] text-[#F2F7FF]'
                            : 'border-[#1054AE]/60 text-[#F2F7FF]'
                        }`}
                      >
                        <Nfc className="w-4 h-4" />
                        {nfcListening ? 'Listening For NFC Card... (Tap To Stop)' : 'Tap NFC Member Card'}
                      </SatinButton>
                    )}
                  </div>
                )}

                <div className="kiosk-card-lookup"><label htmlFor="checkin-card-code">Player QR Card</label><input id="checkin-card-code"
                  type="text"
                  value={scanQR}
                  onChange={e => setScanQR(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleScanCheckIn(e.currentTarget.value); } }}
                  placeholder="Scan Official Club Member QR Card..."
                  autoFocus
                  className="w-full bg-[#132A42] border-2 border-[#1054AE]/50 rounded-xl px-5 py-4 text-white text-lg text-center placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                />

                <SatinButton variant="primary"
                  type="button"
                  onClick={() => handleScanCheckIn()}
                  disabled={!scanQR.trim() || submitting}
                  className="w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <KioskIcon name="checkin" className="w-6 h-6" />}
                  {isNonEnKiosk ? kioskStrings.checkInButton : 'Check In'}
                </SatinButton></div>

                {isClubJaqkDemoBrowserSession() && (
                  <div data-testid="jaqk-sample-card-picker-kiosk-checkin" className="rounded-xl border border-[#1054AE]/40 bg-[#0A1829] p-3 space-y-2">
                    <p className="text-xs font-bold text-[#BDD0E2] text-center">1-Tap Sample Player Card (No Scanner Needed)</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {JAQK_SAMPLE_PLAYER_CARDS.slice(0, 2).map((card) => (
                        <SatinButton
                          key={card.code}
                          variant="secondary"
                          type="button"
                          onClick={() => { setScanQR(card.code); handleScanCheckIn(card.code); }}
                          className="min-h-[44px] px-3 py-2 text-xs font-semibold justify-center"
                        >
                          <QrCode className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                          {card.label} ({card.cardNumber})
                        </SatinButton>
                      ))}
                    </div>
                  </div>
                )}

                {scanError && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-4 text-center">
                    <p className="text-[#EF4444] text-sm font-semibold">{scanError}</p>
                  </div>
                )}

                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => { stopCamera(); stopNfc(); setMode('checkin_pick'); }}
                  className="w-full py-4 rounded-2xl border border-[#445E77] text-[#F2F7FF] text-base font-semibold active:bg-[#132A42]"
                >
                  Enter Player Details
                </SatinButton>
              </div>
            )}

            {/* ===== CHECK-IN: Search By Name ===== */}
            {mode === 'checkin_name' && (
              <div className="w-full max-w-md space-y-4">
                <div className="text-center mb-2">
                  <div className="w-20 h-20 rounded-full bg-[#0C55C0]/20 flex items-center justify-center mx-auto mb-3">
                    <Search className="w-10 h-10 text-[#F2F7FF]" />
                  </div>
                  <h2 className={'reference-title ' + (idQuickFillOpen ? 'id-exception' : noMatchPrompt ? 'missing-exception' : 'name-companion')}>{idQuickFillOpen ? 'ID Barcode Quick-Fill' : noMatchPrompt ? 'No Matching Player' : lang === 'en' ? 'Search By Name' : t(lang, 'checkInByName', 'Check In By Name')}</h2>
                  <label htmlFor="kiosk-search-name">Player Name</label>
                </div>

                {/* Driver's License / ID Quick-Fill (AAMVA) */}
                {!idQuickFillOpen ? (
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => { haptic(); setIdRawInput(''); setIdQuickFillOpen(true); }}
                    className="companion-face face-scan-id w-full py-3 rounded-xl border border-[#1054AE]/60 text-[#F2F7FF] text-sm font-semibold active:bg-[#132A42] flex items-center justify-center gap-2"
                  >
                    <CreditCard className="w-4 h-4" />
                    {t(lang, 'scanDriversLicense', "Scan Driver's License / ID")}
                  </SatinButton>
                ) : (
                  <KioskIdQuickFillDrawer
                    titleText={t(lang, 'idQuickFillTitle', 'ID Barcode Quick-Fill')}
                    hintText={t(lang, 'idQuickFillHint', 'Scan Back Of ID With USB Scanner Or Paste Barcode')}
                    applyLabel={t(lang, 'applyId', 'Apply ID')}
                    cancelLabel={t(lang, 'cancel', 'Cancel')}
                    idRawInput={idRawInput}
                    setIdRawInput={setIdRawInput}
                    onApply={(rawOverride) =>
                      handleApplyAamva(
                        typeof rawOverride === 'string' ? rawOverride : idRawInput,
                        'checkin',
                      )
                    }
                    onClose={() => { setIdQuickFillOpen(false); setIdRawInput(''); }}
                  />
                )}

                <input
                  type="text"
                  id="kiosk-search-name" value={checkinName}
                  onChange={e => setCheckinName(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleNameCheckIn(); }}
                  placeholder="First And Last Name"
                  autoFocus={!idQuickFillOpen}
                  className="w-full bg-[#132A42] border-2 border-[#1054AE]/50 rounded-xl px-5 py-5 text-white text-xl text-center placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                />

                {idDob && (
                  <p className="text-xs text-[#F2F7FF] text-center font-semibold">
                    {t(lang, 'dobLabel', 'DOB')}: {idDob}
                  </p>
                )}

                <SatinButton variant="primary"
                  type="button"
                  onClick={handleNameCheckIn}
                  disabled={checkinName.trim().length < 2 || submitting}
                  className="companion-face face-check-name w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <KioskIcon name="checkin" className="w-6 h-6" />}
                  {t(lang, 'checkIn', 'Check In')}
                </SatinButton>

                {scanError && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-4 text-center space-y-3">
                    <p className="text-[#EF4444] text-sm font-semibold">{scanError}</p>
                    {noMatchPrompt && (
                      <div className="flex gap-2">
                        <SatinButton variant="primary"
                          type="button"
                          onClick={() => {
                            setJoinName(noMatchPrompt.name || '');
                            setScanError('');
                            setNoMatchPrompt(null);
                            fetchGames();
                            setMode('join_name');
                          }}
                          className="flex-1 py-2.5 rounded-lg text-white text-sm font-semibold"
                        >
                          Join Waitlist Instead
                        </SatinButton>
                        <SatinButton variant="secondary"
                          type="button"
                          onClick={() => setMode('signup')}
                          className="flex-1 py-2.5 rounded-lg text-[#F2F7FF] text-sm font-semibold"
                        >
                          See Front Desk
                        </SatinButton>
                      </div>
                    )}
                  </div>
                )}


              </div>
            )}

            {/* ===== CHECK-IN: Search By Phone (With Touch Keypad) ===== */}
            {mode === 'checkin_phone' && (
              <KioskSecondaryFlowPanels
                panel="checkin_phone"
                checkinPhone={checkinPhone}
                setCheckinPhone={setCheckinPhone}
                liveFormatPhone={liveFormatPhone}
                handlePhoneCheckIn={handlePhoneCheckIn}
                submitting={submitting}
                scanError={scanError}
                noMatchPrompt={noMatchPrompt}
                onJoinWaitlistFromPhoneMiss={() => {
                  setJoinPhone(noMatchPrompt?.phone || '');
                  setScanError('');
                  setNoMatchPrompt(null);
                  fetchGames();
                  setMode('join_name');
                }}
              />
            )}

            {mode === 'account_scan' && (
              <div className="kiosk-open-account">
                <h2 className={'reference-title ' + (scanError?.includes('Denied') ? 'denied-companion' : 'open-companion')}>{scanError?.includes('Denied') ? 'Camera Access Denied' : 'Open My Account'}</h2>
                {scanError && <div role="alert" className="kiosk-readout">{scanError}</div>}
                <div className="kiosk-account-access">
                  <div>{cameraActive ? <><video ref={videoRef} playsInline muted /><SatinButton variant="secondary" onClick={stopCamera}>Stop Camera</SatinButton></> :
                    <button type="button" aria-label="Scan Player Card" className="kiosk-scan-photo" onClick={() => startCameraScan(handleAccountCard)}><CardGuide venue={displayVenueName} logo={logoUrl} /><span>{scanError ? 'Retry Camera' : 'Scan Your Player QR Code'}</span></button>}</div>
                  <div><label htmlFor="account-card">Or Enter Player Card Code</label>
                    <input id="account-card" value={scanQR} onChange={e => setScanQR(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && scanQR.trim()) handleAccountCard(scanQR); }} placeholder="Scan Or Enter The Code On Your QR Card" autoComplete="off" />
                    <SatinButton variant="primary" disabled={!scanQR.trim()} className="companion-face face-open" onClick={() => handleAccountCard(scanQR)}>Open My Account</SatinButton>
                    {isClubJaqkDemoBrowserSession() && (
                      <div data-testid="jaqk-sample-card-picker-kiosk-account" className="mt-3 pt-3 border-t border-[#445E77] space-y-2">
                        <p className="text-xs font-bold text-[#BDD0E2]">1-Tap Sample Player Card:</p>
                        <div className="flex flex-wrap gap-2">
                          {JAQK_SAMPLE_PLAYER_CARDS.slice(0, 2).map((card) => (
                            <SatinButton
                              key={card.code}
                              variant="secondary"
                              size="sm"
                              onClick={() => { setScanQR(card.code); handleAccountCard(card.code); }}
                              className="min-h-[44px] px-3 text-xs font-semibold"
                            >
                              <QrCode className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                              {card.label} ({card.cardNumber})
                            </SatinButton>
                          ))}
                        </div>
                      </div>
                    )}</div>
                </div>
              </div>
            )}

            {/* ===== SCAN CARD MODE (JOIN WAITLIST) ===== */}
            {mode === 'scan_join' && (
              <div className="w-full max-w-md space-y-4">
                <div className="text-center mb-2">
                  <div className="w-20 h-20 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto mb-3">
                    <KioskIcon name="checkin" className="w-10 h-10 text-[#F2F7FF]" />
                  </div>
                  <h2 className="reference-title scan-companion">Scan Player Card</h2>
                  <p className="text-[#BDD0E2] text-sm">Hold Your Card QR Code Up To The Scanner</p>
                </div>

                {cameraActive ? (
                  <div className="space-y-2">
                    <div className="rounded-xl overflow-hidden border-2 border-[#1054AE] bg-black">
                      <video ref={videoRef} playsInline muted className="w-full aspect-[4/3] object-cover" />
                    </div>
                    <SatinButton variant="secondary"
                      type="button"
                      onClick={stopCamera}
                      className="w-full py-3 rounded-xl text-[#BDD0E2] text-sm font-semibold"
                    >
                      Stop Camera
                    </SatinButton>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2">
                    <SatinButton variant="secondary"
                      type="button"
                      onClick={() => startCameraScan((val) => handleScanJoinWaitlist(val))}
                      className="w-full py-3 rounded-xl border border-[#445E77] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#132A42]"
                    >
                      <Camera className="w-4 h-4" /> Use Front Camera Scanner
                    </SatinButton>
                    {nfcSupported && (
                      <SatinButton variant="primary"
                        type="button"
                        onClick={() => {
                          haptic();
                          if (nfcListening) stopNfc();
                          else startNfcTap((val) => handleScanJoinWaitlist(val));
                        }}
                        className={`w-full py-3 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2 active:bg-[#132A42] ${
                          nfcListening
                            ? 'border-[#1054AE] text-[#F2F7FF]'
                            : 'border-[#1054AE]/60 text-[#F2F7FF]'
                        }`}
                      >
                        <Nfc className="w-4 h-4" />
                        {nfcListening ? 'Listening For NFC Card... (Tap To Stop)' : 'Tap NFC Member Card'}
                      </SatinButton>
                    )}
                  </div>
                )}

                <input
                  type="text"
                  value={scanQR}
                  onChange={e => setScanQR(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleScanJoinWaitlist(e.currentTarget.value); } }}
                  placeholder="Waiting For Scan..."
                  autoFocus
                  className="w-full bg-[#132A42] border-2 border-[#1054AE]/50 rounded-xl px-5 py-4 text-white text-lg text-center placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                />

                <SatinButton variant="primary"
                  type="button"
                  onClick={() => handleScanJoinWaitlist()}
                  disabled={!scanQR.trim() || submitting}
                  className="w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#22558D] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <KioskIcon name="waiting" className="w-6 h-6" />}
                  Continue To Game Select
                </SatinButton>

                {scanError && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-4 text-center">
                    <p className="text-[#EF4444] text-sm font-semibold">{scanError}</p>
                  </div>
                )}

                {isClubJaqkDemoBrowserSession() && (
                  <div data-testid="jaqk-sample-card-picker-kiosk-waitlist" className="rounded-xl border border-[#1054AE]/40 bg-[#0A1829] p-3 space-y-2">
                    <p className="text-xs font-bold text-[#BDD0E2] text-center">1-Tap Sample Player Card (No Scanner Needed)</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {JAQK_SAMPLE_PLAYER_CARDS.slice(0, 2).map((card) => (
                        <SatinButton
                          key={card.code}
                          variant="secondary"
                          type="button"
                          onClick={() => { setScanQR(card.code); handleScanJoinWaitlist(card.code); }}
                          className="min-h-[44px] px-3 py-2 text-xs font-semibold justify-center"
                        >
                          <QrCode className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                          {card.label} ({card.cardNumber})
                        </SatinButton>
                      ))}
                    </div>
                  </div>
                )}

                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={() => { stopCamera(); stopNfc(); fetchGames(); setMode('join_name'); }}
                    className="text-[#F2F7FF] text-sm font-semibold underline"
                  >
                    Enter Name Manually Instead
                  </button>
                </div>
              </div>
            )}

            {/* ===== JOIN WAITLIST: Enter Name & Phone ===== */}
            {mode === 'join_name' && (
              <div className="w-full max-w-md space-y-4">
                <h2 className="reference-title waiting-title text-center">{isNonEnKiosk ? kioskStrings.joinWaitlistTab : 'Join Waiting List'}</h2><div className="kiosk-steps" aria-label="Waiting List Progress"><span aria-current="step">1. Identify</span><span>2. {isNonEnKiosk ? kioskStrings.selectGameLabel : 'Select Game'}</span></div>

                {scanError && (
                  <div
                    role="alert"
                    data-testid="kiosk-join-name-scan-error"
                    className="rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/50 px-4 py-3 text-sm font-semibold text-[#F2F7FF] text-center"
                  >
                    {scanError}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5">
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => openScanner('scan_join', handleScanJoinWaitlist)}
                    className="companion-face face-wait-scan py-3.5 px-3 rounded-2xl border-2 border-[#1054AE] text-[#F2F7FF] text-sm font-semibold active:bg-[#132A42] flex items-center justify-center gap-2"
                  >
                    <KioskIcon name="checkin" className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                    <span>{t(lang, 'scanPlayerCard', 'Scan Player Card')}</span>
                  </SatinButton>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => { haptic(); setIdRawInput(''); setIdQuickFillOpen(v => !v); }}
                    className="companion-face face-wait-id py-3.5 px-3 rounded-2xl border-2 border-[#1054AE] text-[#F2F7FF] text-sm font-semibold active:bg-[#132A42] flex items-center justify-center gap-2"
                  >
                    <CreditCard className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                    <span>{t(lang, 'scanId', 'Scan ID')}</span>
                  </SatinButton>
                </div>

                {/* Driver's License / ID Quick-Fill (AAMVA) Panel */}
                {idQuickFillOpen && (
                  <KioskIdQuickFillDrawer
                    titleText={t(lang, 'idQuickFillTitle', 'ID Barcode Quick-Fill')}
                    hintText={t(lang, 'idQuickFillHint', 'Scan Back Of ID With USB Scanner Or Paste Barcode')}
                    applyLabel={t(lang, 'applyId', 'Apply ID')}
                    cancelLabel={t(lang, 'cancel', 'Cancel')}
                    idRawInput={idRawInput}
                    setIdRawInput={setIdRawInput}
                    onApply={(rawOverride) =>
                      handleApplyAamva(
                        typeof rawOverride === 'string' ? rawOverride : idRawInput,
                        'join',
                      )
                    }
                    onClose={() => { setIdQuickFillOpen(false); setIdRawInput(''); }}
                  />
                )}

                <div className="flex items-center gap-3">
                  <div className="flex-1 h-px bg-[#445E77]/60" />
                  <span className="text-xs text-[#BDD0E2]">{t(lang, 'orEnterManually', 'Or Enter Manually')}</span>
                  <div className="flex-1 h-px bg-[#445E77]/60" />
                </div>

                <div>
                  <label className="text-sm text-[#BDD0E2] mb-1 block">{isNonEnKiosk ? kioskStrings.fullNameLabel : t(lang, 'yourName', 'Your Name *')}</label>
                  <input
                    type="text"
                    value={joinName}
                    onChange={e => setJoinName(e.target.value)}
                    placeholder="First And Last Name"
                    className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-5 py-4 text-white text-xl text-center placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                  />
                  {idDob && (
                    <p className="text-xs text-[#F2F7FF] mt-1.5 text-center font-semibold">
                      {t(lang, 'dobLabel', 'DOB')}: {idDob}
                    </p>
                  )}
                </div>

                <div>
                  <label className="text-sm text-[#BDD0E2] mb-1 block">{isNonEnKiosk ? kioskStrings.phoneLabel : t(lang, 'mobilePhone', 'Mobile Phone (For SMS Seat Alert)')}</label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    value={joinPhone}
                    onChange={e => setJoinPhone(liveFormatPhone(e.target.value))}
                    placeholder="555-123-4567"
                    className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-5 py-4 text-white text-xl font-mono text-center placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                  />
                </div>

                <SatinButton variant="primary"
                  type="button"
                  onClick={() => { if (joinName.trim()) { fetchGames(); setMode('join_game'); } }}
                  disabled={!joinName.trim()}
                  className="companion-face face-next w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#22558D] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <ChevronRight className="w-6 h-6" />
                  {t(lang, 'nextSelectGame', 'Next - Select Game')}
                </SatinButton>
              </div>
            )}

            {/* ===== JOIN WAITLIST: Select Game(s) ===== */}
            {mode === 'join_game' && (
              <div className="w-full max-w-md space-y-4">
                <h2 className="reference-title waiting-title text-center">{isNonEnKiosk ? kioskStrings.joinWaitlistTab : 'Join Waiting List'}</h2><div className="kiosk-steps" aria-label="Waiting List Progress"><span>1. Identify</span><span aria-current="step">2. {isNonEnKiosk ? kioskStrings.selectGameLabel : 'Select Game'}</span></div>
                <p className="kiosk-player-row"><KioskIcon name="member" /> <strong>{titleCase(joinName)}</strong>
                </p>

                {gamesLoading ? (
                  <div className="text-center py-10">
                    <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin mx-auto mb-2" />
                    <p className="text-sm text-[#BDD0E2]">Loading Available Games...</p>
                  </div>
                ) : gamesError ? (
                  <div className="text-center py-8 space-y-3">
                    <p className="text-sm text-[#EF4444] font-semibold">{gamesError}</p>
                    <SatinButton variant="primary"
                      type="button"
                      onClick={fetchGames}
                      className="px-6 py-3 rounded-xl text-white text-sm font-semibold"
                    >
                      Retry
                    </SatinButton>
                  </div>
                ) : availableGames.length === 0 ? (
                  <div className="text-center py-10">
                    <h2 className="reference-title empty-exception">No Games Currently Spread</h2>
                    <p className="text-sm text-[#BDD0E2] mt-2">Please Check With The Floor For Today&apos;s Games.</p>
                  </div>
                ) : (
                  <div className="kiosk-game-options">
                    {availableGames.map(g => {
                      const isSelected = selectedGames.some(s => s.label === g.label);
                      return (
                        <SatinButton variant={isSelected ? "primary" : "secondary"}
                          key={g.label}
                          aria-pressed={isSelected}
                          type="button"
                          onClick={() => {
                            haptic();
                            if (isSelected) {
                              setSelectedGames(selectedGames.filter(s => s.label !== g.label));
                            } else {
                              setSelectedGames([...selectedGames, g]);
                            }
                          }}
                          className={`py-4 px-3 rounded-2xl text-center border-2 ${isSelected
                            ? 'border-[#1054AE] text-white'
                            : 'border-[#445E77] text-[#F2F7FF] active:border-[#1054AE]'
                            }`}
                        >
                          <p className="text-lg font-bold">{[g.stakes, g.displayName].filter(Boolean).join(' ')}</p>
                          <p className="text-xs text-[#BDD0E2] mt-1">
                            {g.waiting_count} {g.waiting_count === 1 ? 'Player Waiting' : 'Players Waiting'}
                            {g.running_tables > 0 ? ` · ${g.running_tables} Running` : ''}
                          </p>

                        </SatinButton>
                      );
                    })}
                  </div>
                )}

                <label className="block">Mobile Phone For Seat Alerts
                  <input type="tel" value={joinPhone} onChange={event => setJoinPhone(liveFormatPhone(event.target.value))} placeholder="555-123-4567" />
                </label>
                {availableGames.length > 0 && (
                  <SatinButton variant="primary"
                    type="button"
                    onClick={submitJoinWaitlist}
                    disabled={submitting || !selectedGames.length}
                    className="w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#22558D] disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {submitting ? <Loader2 className="w-6 h-6 animate-spin" /> : <Plus className="w-6 h-6" />}
                    {isNonEnKiosk ? kioskStrings.joinButton : 'Join Waiting List'}
                  </SatinButton>
                )}


              </div>
            )}

            {/* ===== WAITLIST TICKET ===== */}
            {mode === 'success' && !checkInComplete && (
              <KioskSecondaryFlowPanels
                panel="waitlist_ticket"
                lang={lang}
                successMeta={successMeta}
                statusQrImg={statusQrImg}
                successMsg={successMsg}
                checkinIsWaitlisted={checkinIsWaitlisted}
                printingReceipt={printingReceipt}
                printStatus={printStatus}
                onDone={reset}
              />
            )}

          </section>
        )}

        {/* Branding */}
        <footer className="kiosk-footer">
          <p>Powered By Smarter.Poker</p>
        </footer>
      </main>

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#DC2626',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8, maxWidth: 360
        }}>
          <span>{toast.text}</span>
          <button type="button" aria-label="Dismiss Notification" onClick={() => setToast(null)} style={{
            background: 'none', border: 'none', color: '#fff',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8
          }}>×</button>
        </div>
      )}
    </div>
  );
}
