/**
 * Membership Gate / Player Kiosk
 * /commander/kiosk
 *
 * Self-service entrance terminal for players entering the poker room:
 * - Check In: Scan Player Card / Search By Name / Search By Phone (persists real DB check-in via /api/commander/members/checkin + waitlist arrival)
 * - Join Waitlist: Scan Card or Enter Name/Phone, select from live spreadable games (game-types + active tables + waitlist), shows instant Queue Position, Estimated Wait, SMS confirmation & Status QR
 * - Add Time / Buy Hours: Self-service time purchase wired to POST /api/commander/kiosk/buy-time
 * - New Member: self sign-up form (player record, no membership; QA wave 2 A21)
 * - 60-second inactivity PII auto-reset back to the Welcome attract screen
 */
import { useQrImage } from '../../src/lib/commander/useQrImage';
import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;
import dynamic from 'next/dynamic';
import { useRouter } from 'next/router';

const KioskTournamentPanel = dynamic(
  () => import('../../src/components/commander/kiosk/KioskTournamentPanel'),
  { ssr: false }
);
const KioskCompRedemptionPanel = dynamic(
  () => import('../../src/components/commander/kiosk/KioskCompRedemptionPanel'),
  { ssr: false }
);
import SEOHead from '../../src/components/seo/SEOHead';
import {
  UserCheck, Users, Search, Phone, ChevronRight, Loader2, CheckCircle2,
  AlertTriangle, Plus, X, Timer, QrCode, Camera, ArrowLeft, Delete, MessageSquare, CreditCard,
  Nfc, Printer, Gift
} from 'lucide-react';
import { SatinButton } from '../../src/components/commander/shared/Satin';
import { useCommanderSync, broadcastChange } from '../../src/lib/commander/useCommanderSync';
import useWakeLock from '../../src/hooks/useWakeLock';
import InlineStyle from '../../src/components/commander/shared/InlineStyle';
import useClubBranding from '../../src/lib/commander/useClubBranding';
import { busEmit } from '../../src/engine/EventBus';
import { getStaffSession } from '../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../src/lib/commander/commanderFetch';
import { formatPhone, titleCase } from '../../src/lib/commander/formatters';
import { apiData, asArray } from '../../src/lib/commander/apiShape';
import { getCommanderLang, setCommanderLang, t } from '../../src/lib/commander/i18n';
import { isWebNfcSupported, startNfcScan, parseCardPayload } from '../../src/lib/commander/nfcReader';
import { attachWindowHardwareWedge, isMemberCardScan } from '../../src/lib/commander/hardwareWedge';
import {
  buildEscPosReceipt,
  isDirectPrintSupported,
  isSilentAutoPrintEnabled,
  isThermalPrinterConnected,
  connectThermalPrinter,
  tryReconnectThermalPrinter,
  subscribeThermalPrinter,
  disconnectThermalPrinter,
  printEscPosReceipt,
} from '../../src/lib/commander/escposPrinter';
import { printHtml } from '../../src/lib/commander/receiptTemplates';
import KioskSelfSignup from '../../src/components/commander/kiosk/KioskSelfSignup';
import RoomAnnouncementBanner from '../../src/components/commander/shared/RoomAnnouncementBanner';

const IDLE_RESET_MS = 60 * 1000; // 60s PII auto-reset on interactive screens
const SUCCESS_RESET_MS = 12 * 1000; // 12s auto-reset on success screen

const TIME_PACKAGES = [
  { minutes: 60, label: '1 Hour', sub: '60 Min' },
  { minutes: 120, label: '2 Hours', sub: '120 Min' },
  { minutes: 240, label: '4 Hours', sub: '240 Min' },
  { minutes: 480, label: 'Day Pass', sub: '8 Hours' }
];

function liveFormatPhone(value) {
  const digits = String(value || '').replace(/\D/g, '').slice(0, 10);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
}

function normalizeScanToken(raw) {
  return parseCardPayload(raw);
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

function normalizeGameKey(gameType, stakes) {
  const g = String(gameType || 'NLH').trim().toUpperCase();
  const s = String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
  return `${g}|${s}`;
}

function extractErrorMsg(json, fallback) {
  const e = json?.error;
  if (!e) return json?.message || fallback;
  if (typeof e === 'string') return e;
  return e.message || fallback;
}

function checkMemberRestricted(member) {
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

function NumericKeypad({ value, onChange, maxDigits = 10 }) {
  const append = (digit) => {
    const digits = String(value || '').replace(/\D/g, '');
    if (digits.length >= maxDigits) return;
    onChange(liveFormatPhone(digits + digit));
  };
  const backspace = () => {
    const digits = String(value || '').replace(/\D/g, '').slice(0, -1);
    onChange(liveFormatPhone(digits));
  };
  const clear = () => onChange('');

  return (
    <div className="grid grid-cols-3 gap-2 pt-1">
      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(d => (
        <SatinButton variant="secondary"
          key={d}
          type="button"
          onClick={() => append(d)}
          className="py-3.5 rounded-xl border border-[#445E77] text-white text-xl font-bold active:bg-[#132A42]"
        >
          {d}
        </SatinButton>
      ))}
      <SatinButton variant="danger"
        type="button"
        onClick={clear}
        className="py-3.5 rounded-xl border border-[#445E77] text-[#EF4444] text-sm font-bold active:bg-[#132A42]"
      >
        Clear
      </SatinButton>
      <SatinButton variant="secondary"
        type="button"
        onClick={() => append('0')}
        className="py-3.5 rounded-xl border border-[#445E77] text-white text-xl font-bold active:bg-[#132A42]"
      >
        0
      </SatinButton>
      <SatinButton variant="secondary"
        type="button"
        onClick={backspace}
        aria-label="Backspace"
        className="py-3.5 rounded-xl border border-[#445E77] text-[#F2F7FF] flex items-center justify-center active:bg-[#132A42]"
      >
        <Delete className="w-5 h-5" />
      </SatinButton>
    </div>
  );
}

export default function MembershipKiosk() {
  useEffect(() => { busEmit.sessionStart('commander-kiosk'); }, []);
  const router = useRouter();
  const { clubName, logoUrl } = useClubBranding();

  // Modes: home | checkin_pick | checkin_scan | checkin_name | checkin_phone
  // | scan_join | join_name | join_game | buy_time_scan | buy_time_select | success
  const [mode, setMode] = useState('home');
  const [submitting, setSubmitting] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');
  const [successMeta, setSuccessMeta] = useState(null); // { position, estimatedWait, statusId, smsSent, timeReceipt }
  const [showNewMemberPopup, setShowNewMemberPopup] = useState(false);
  const [venueName, setVenueName] = useState('');
  const [venueId, setVenueId] = useState(null);
  const [staffHeader, setStaffHeader] = useState('');
  const announcementHeaders = useMemo(() => (staffHeader ? { 'x-staff-session': staffHeader } : undefined), [staffHeader]);
  const [staffMissing, setStaffMissing] = useState(false);
  const [sessionChecked, setSessionChecked] = useState(false);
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

  // Buy-Time Kiosk state
  const [buyTimeMember, setBuyTimeMember] = useState(null);
  const [selectedMinutes, setSelectedMinutes] = useState(60);
  const [buyTimeRatePerHour, setBuyTimeRatePerHour] = useState(12);
  const [buyTimeStaffPin, setBuyTimeStaffPin] = useState('');
  const [buyTimeIntentKey, setBuyTimeIntentKey] = useState('');

  // Optional Front-Camera QR Scanner (when BarcodeDetector is available)
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const scanIntervalRef = useRef(null);

  // Web NFC Card Tap-In & ESC/POS Direct Thermal Printer Hardware state
  const [nfcSupported, setNfcSupported] = useState(false);
  const [nfcListening, setNfcListening] = useState(false);
  const stopNfcRef = useRef(null);
  const [directPrintSupported, setDirectPrintSupported] = useState(false);
  const [thermalConnected, setThermalConnected] = useState(false);
  const [thermalBusy, setThermalBusy] = useState(false);
  const [printingReceipt, setPrintingReceipt] = useState(false);

  // Toast notification state
  const [toast, setToast] = useState(null);
  const autoPrintedMetaRef = useRef(null);

  // Language (EN / ES) state hydrated after mount for SSR safety
  const [lang, setLang] = useState('en');

  // Driver's License / ID Quick-Fill (AAMVA PDF417) state
  const [idQuickFillOpen, setIdQuickFillOpen] = useState(false);
  const [idRawInput, setIdRawInput] = useState('');
  const [idDob, setIdDob] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined') setOrigin(window.location.origin);
    setLang(getCommanderLang());
    setNfcSupported(isWebNfcSupported());
    setDirectPrintSupported(isDirectPrintSupported());
    setThermalConnected(isThermalPrinterConnected());
    const unsubPrinter = subscribeThermalPrinter((info) => {
      setThermalConnected(Boolean(info?.connected));
    });
    tryReconnectThermalPrinter().then((res) => {
      if (res?.connected) setThermalConnected(true);
    }).catch(() => {});
    return () => {
      unsubPrinter();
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

  // Load staff session and language synchronously before browser paint so
  // unpaired kiosks never flash the interactive home screen and Spanish
  // kiosks never flash English.
  useIsomorphicLayoutEffect(() => {
    setLang(getCommanderLang());
    try {
      const staffStr = getStaffSession();
      if (staffStr) {
        const staffData = JSON.parse(staffStr);
        if (staffData.venue_name) setVenueName(staffData.venue_name);
        if (staffData.venue_id) setVenueId(staffData.venue_id);
        setStaffHeader(staffStr);
        if (!staffData.venue_id) setStaffMissing(true);
      } else {
        setStaffMissing(true);
      }
    } catch (e) {
      console.warn('[kiosk.js]', e);
      setStaffMissing(true);
    } finally {
      setSessionChecked(true);
    }
  }, []);

  useWakeLock();
  const [kioskLocked, setKioskLocked] = useState(false);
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
        headers: { 'Content-Type': 'application/json' },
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
  }, []);
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('lock') === '1') window.localStorage.setItem('commander_kiosk_locked', '1');
      const locked = window.localStorage.getItem('commander_kiosk_locked') === '1';
      setKioskLocked(locked);
      if (params.get('lock') === '0' && locked) tryUnlock('');
    } catch {
      setKioskLocked(false);
    }
  }, [tryUnlock]);

  const stopCamera = useCallback(() => {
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
    stopCamera();
    stopNfc();
    setMode('home');
    setSuccessMsg('');
    setSuccessMeta(null);
    setShowNewMemberPopup(false);
    setJoinName('');
    setJoinPhone('');
    setSelectedGames([]);
    setScanQR('');
    setScanError('');
    setNoMatchPrompt(null);
    setCheckinIsWaitlisted(true);
    setCheckinName('');
    setCheckinPhone('');
    setBuyTimeMember(null);
    setSelectedMinutes(60);
    setIdQuickFillOpen(false);
    setIdRawInput('');
    setIdDob('');
  }, [stopCamera, stopNfc]);

  // 60-second inactivity PII auto-reset across ALL non-home screens (+ 12s on success)
  useEffect(() => {
    if (mode === 'home') return;
    const timeoutMs = mode === 'success' ? SUCCESS_RESET_MS : IDLE_RESET_MS;
    let timer = setTimeout(reset, timeoutMs);

    const bumpActivity = () => {
      if (mode === 'success') return;
      clearTimeout(timer);
      timer = setTimeout(reset, IDLE_RESET_MS);
    };

    window.addEventListener('pointerdown', bumpActivity, { passive: true });
    window.addEventListener('keydown', bumpActivity);
    window.addEventListener('touchstart', bumpActivity, { passive: true });

    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerdown', bumpActivity);
      window.removeEventListener('keydown', bumpActivity);
      window.removeEventListener('touchstart', bumpActivity);
    };
  }, [mode, reset]);

  // The New Member form clears itself after a finished sign-up (in
  // KioskSelfSignup); a half-typed form is never closed under the player.

  // Fetch spreadable games: merge venue game-types + live cash tables + existing waitlist
  const fetchGames = useCallback(async () => {
    if (!venueId) return;
    setGamesLoading(true);
    setGamesError('');
    try {
      const headers = staffHeader ? { 'x-staff-session': staffHeader } : {};
      const [gtRes, tblRes, wlRes] = await Promise.all([
        commanderFetch(`/api/commander/game-types?venue_id=${venueId}`, { headers }).catch(() => null),
        commanderFetch(`/api/commander/tables?venue_id=${venueId}`, { headers }).catch(() => null),
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, { headers }).catch(() => null)
      ]);

      const [gtJson, tblJson, wlJson] = await Promise.all([
        gtRes && gtRes.ok ? gtRes.json().catch(() => ({})) : Promise.resolve({}),
        tblRes && tblRes.ok ? tblRes.json().catch(() => ({})) : Promise.resolve({}),
        wlRes && wlRes.ok ? wlRes.json().catch(() => ({})) : Promise.resolve({})
      ]);

      if ((!gtRes || !gtRes.ok) && (!tblRes || !tblRes.ok) && (!wlRes || !wlRes.ok)) {
        setGamesError('Could Not Load Available Games. Tap Retry.');
        setGamesLoading(false);
        return;
      }

      const merged = new Map();
      const upsertGame = (gameType, stakes, patch = {}) => {
        const gCode = String(gameType || '').trim().toUpperCase();
        const sClean = formatStakesLabel(stakes);
        if (!gCode) return;
        const key = normalizeGameKey(gCode, sClean);
        const existing = merged.get(key) || {
          game_type: gCode,
          stakes: sClean || '',
          label: sClean ? `${sClean} ${gCode}` : gCode,
          running_tables: 0,
          waiting_count: 0
        };
        merged.set(key, {
          ...existing,
          running_tables: existing.running_tables + (patch.running_tables || 0),
          waiting_count: existing.waiting_count + (patch.waiting_count || 0)
        });
      };

      // 1. Live cash tables (in_use or reserved)
      const tablesArr = Array.isArray(tblJson?.data)
        ? tblJson.data
        : asArray(apiData(tblJson).tables);
      tablesArr
        .filter(t => t && t.mode === 'cash' && ['in_use', 'reserved'].includes(t.status))
        .forEach(t => {
          const liveGame = Array.isArray(t.commander_games)
            ? t.commander_games.find(g => g && g.status !== 'closed')
            : null;
          const gt = liveGame?.game_type || t.game_type;
          const st = liveGame?.stakes || t.stakes;
          if (gt) upsertGame(gt, st, { running_tables: 1 });
        });

      // 2. Configured venue game-types catalog (so empty waitlists still show spreadable games!)
      const gameTypesArr = asArray(gtJson?.data);
      gameTypesArr
        .filter(gt => gt && gt.is_active !== false)
        .forEach(gt => {
          upsertGame(gt.short_code || gt.name, gt.stakes);
        });

      // 3. Existing waitlist entries (counts waiting players per game+stakes)
      const wlArr = asArray(wlJson?.data);
      wlArr
        .filter(e => e && e.status === 'waiting')
        .forEach(e => {
          upsertGame(e.game_type, e.stakes, { waiting_count: 1 });
        });

      setAvailableGames(Array.from(merged.values()));
    } catch (e) {
      console.warn('[kiosk.js]', e);
      setGamesError('Could Not Load Available Games. Tap Retry.');
    } finally {
      setGamesLoading(false);
    }
  }, [venueId, staffHeader]);

  useCommanderSync(venueId, () => { fetchGames(); }, { entities: ['waitlist', 'games', 'tables'] });

  // Helper: Check in matching waitlist entries for a member (returns matched game labels)
  const checkInMatchingWaitlist = async (memberName, memberPhone) => {
    try {
      const res = await commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, {
        headers: { 'x-staff-session': staffHeader }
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
        if (normPhone.length >= 7 && wPhone && normPhone === wPhone) return true;
        if (normName && wName && wName === normName) return true;
        return false;
      });
      const checkedGames = [];
      for (const entry of matches) {
        const patchRes = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader },
          body: JSON.stringify({ checked_in_at: new Date().toISOString() })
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
      headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader },
      body: JSON.stringify({ member_id: memberId })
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

  // Connect / Disconnect ESC/POS WebSerial Thermal Printer
  const handleToggleThermalPrinter = async () => {
    if (thermalBusy) return;
    if (thermalConnected) {
      setThermalBusy(true);
      try {
        await disconnectThermalPrinter();
        setThermalConnected(false);
        setToast({ type: 'success', text: 'Thermal Printer Disconnected' });
      } finally {
        setThermalBusy(false);
      }
      return;
    }
    setThermalBusy(true);
    try {
      const result = await connectThermalPrinter();
      if (result.connected) {
        setThermalConnected(true);
        const pName = result.printer?.name || 'Thermal Printer';
        const modeLabel = result.protocol === 'star-graphic'
          ? 'Star Graphic'
          : (result.transport === 'usb' ? 'USB ESC/POS' : `${result.baudRate || 9600} Baud`);
        setToast({ type: 'success', text: `${pName} Connected (${modeLabel})` });
      } else {
        setThermalConnected(false);
        setToast({ type: 'error', text: result.error || 'Could Not Connect To Thermal Printer.' });
      }
    } finally {
      setThermalBusy(false);
    }
  };

  const openBrowserReceiptPrint = (receiptPayload) => {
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
  <h1>${escapeHtml(receiptPayload.venueName || 'Club Commander Poker Room')}</h1>
  <h2>${escapeHtml(receiptPayload.title || 'Kiosk Receipt')}</h2>
  ${rowsHtml}
  ${receiptPayload.total ? `<div class="total"><span>TOTAL</span><span>${escapeHtml(receiptPayload.total)}</span></div>` : ''}
  <div class="footer">${escapeHtml(receiptPayload.footer || 'Thank You For Playing')}</div>
</body>
</html>`;
    return printHtml(html, { title: receiptPayload.title || 'Kiosk Receipt' });
  };

  const handlePrintKioskReceipt = async () => {
    if (printingReceipt) return;
    setPrintingReceipt(true);
    try {
      const stamp = new Date();
      const venueTitle = venueName || (clubName && clubName !== 'Poker Room' ? clubName : 'Club Commander Poker Room');
      const receiptTitle = successMeta?.receiptTitle || (
        successMeta?.timeReceipt ? 'Time Purchase Receipt' : (successMeta?.position ? 'Waitlist Ticket' : 'Member Check-In Receipt')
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
        lines.push({ label: 'Est Wait', value: `~${successMeta.estimatedWait} Min` });
      }
      if (successMeta?.timeReceipt) {
        lines.push({ label: 'Minutes Added', value: `+${successMeta.timeReceipt.minutesAdded} Min` });
        lines.push({ label: 'New Balance', value: `${successMeta.timeReceipt.newBalance} Min` });
      }
      const receiptPayload = {
        venueName: venueTitle,
        title: receiptTitle,
        lines,
        total: successMeta?.amountPaid ? `$${Number(successMeta.amountPaid).toFixed(2)}` : '',
        footer: 'Smarter.Poker Club Commander Kiosk',
      };

      const escBytes = buildEscPosReceipt(receiptPayload);
      const result = await printEscPosReceipt(escBytes);
      if (result.printed) {
        setThermalConnected(true);
        setToast({ type: 'success', text: `Receipt Printed On ${result.printer?.name || 'Thermal Printer'}` });
        return;
      }
      if (result.error) setThermalConnected(false);

      const opened = openBrowserReceiptPrint(receiptPayload);
      if (opened) {
        setToast({ type: 'success', text: 'Receipt Auto-Printed' });
      } else {
        setToast({ type: 'error', text: 'Could Not Auto-Print Receipt. Check Printer Settings.' });
      }
    } finally {
      setPrintingReceipt(false);
    }
  };

  // Standard Auto-Print: print receipt automatically whenever a kiosk action succeeds
  useEffect(() => {
    if (!successMeta || autoPrintedMetaRef.current === successMeta) return;
    autoPrintedMetaRef.current = successMeta;
    if (isSilentAutoPrintEnabled()) {
      handlePrintKioskReceipt();
    }
  }, [successMeta]);

  // Start optional camera QR scanner for scan modes (native BarcodeDetector + lazy zxing-wasm fallback)
  const startCameraScan = async (onDetected) => {
    setScanError('');
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setScanError('Camera QR Scanner Is Unavailable On This Device. Use USB Scanner Or Type Card Number.');
      return;
    }
    setCameraActive(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      const [{ ensureQrFallbackInstalled }, { decodeQrFromSource }] = await Promise.all([
        import('../../src/lib/commander/registerQrFallback'),
        import('../../src/lib/commander/qrDecode'),
      ]);
      ensureQrFallbackInstalled();
      scanIntervalRef.current = setInterval(async () => {
        if (!streamRef.current) return;
        if (videoRef.current && videoRef.current.srcObject !== streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          videoRef.current.play().catch(() => {});
        }
        if (!videoRef.current || videoRef.current.readyState < 2) return;
        try {
          const decoded = await decodeQrFromSource(videoRef.current);
          if (decoded?.ok && decoded.value) {
            stopCamera();
            setScanQR(decoded.value);
            onDetected(decoded.value);
          }
        } catch { /* ignore transient frame errors */ }
      }, 220);
    } catch {
      stopCamera();
      setScanError('Camera Access Denied. Please Use Scanner Or Type Card Number.');
    }
  };

  // Standalone Bluetooth / USB hardware-wedge scanner support on Kiosk (PowerHost is excluded on /commander/kiosk)
  const kioskWedgeHandlerRef = useRef(null);
  useEffect(() => {
    if (!venueId) return undefined;
    const detach = attachWindowHardwareWedge({
      onScan: (parsed) => {
        if (!isMemberCardScan(parsed)) return;
        const code = parsed.code || parsed.raw;
        if (code) kioskWedgeHandlerRef.current?.(code);
      },
    });
    return () => detach();
  }, [venueId]);

  // ── SCAN CARD: Check In ──
  const handleScanCheckIn = async (overrideCode) => {
    const rawCode = normalizeScanToken(overrideCode !== undefined ? overrideCode : scanQR);
    if (!rawCode || !venueId) return;
    setSubmitting(true);
    setScanError('');
    try {
      // 1. Look up member without mutating visits yet (so banned/suspended checks + checkin API own the write)
      const res = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader },
        body: JSON.stringify({ qr_code: rawCode, venue_id: venueId, record_visit: false })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success || !apiData(json).member) {
        setScanError(extractErrorMsg(json, 'Card Not Recognized. Please Try Again Or Search By Name.'));
        return;
      }
      const member = apiData(json).member;
      const restrictedErr = checkMemberRestricted(member);
      if (restrictedErr) {
        setScanError(restrictedErr);
        return;
      }

      // 2. Persist real DB check-in via POST /api/commander/members/checkin
      const checkinResult = await recordMemberCheckIn(member.id);
      if (!checkinResult.ok) {
        setScanError(checkinResult.error);
        return;
      }

      // 3. Also check in matching waitlist entries
      const fullName = member.name || `${member.first_name || ''} ${member.last_name || ''}`.trim();
      const checkedGames = await checkInMatchingWaitlist(fullName, member.phone);

      setCheckinIsWaitlisted(true);
      setSuccessMeta({
        receiptTitle: 'Member Check-In Receipt',
        playerName: titleCase(member.first_name || fullName || 'Player'),
        gamesLabel: checkedGames.join(', '),
      });
      setSuccessMsg(
        checkedGames.length > 0
          ? `${titleCase(member.first_name || fullName || 'Player')} Checked In!\n${checkedGames.join(', ')}`
          : `${titleCase(member.first_name || fullName || 'Player')} Checked In!`
      );
      setMode('success');
    } catch (err) {
      console.warn('[kiosk.js]', err);
      setScanError('Scan Failed. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  };

  // ── CHECK IN BY NAME (real waitlist + member DB write, zero fake success) ──
  const handleNameCheckIn = async () => {
    const q = checkinName.trim();
    if (!q || q.length < 2 || !venueId) return;
    setSubmitting(true);
    setScanError('');
    setNoMatchPrompt(null);
    try {
      const [wlRes, memRes] = await Promise.all([
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, {
          headers: { 'x-staff-session': staffHeader }
        }),
        commanderFetch(`/api/commander/members?venue_id=${venueId}&search=${encodeURIComponent(q)}&limit=10`, {
          headers: { 'x-staff-session': staffHeader }
        })
      ]);

      const wlJson = wlRes.ok ? await wlRes.json().catch(() => ({})) : {};
      const memJson = memRes.ok ? await memRes.json().catch(() => ({})) : {};

      if (!wlRes.ok && !memRes.ok) {
        setScanError('Check-In Service Temporarily Unavailable. Please See Front Desk.');
        return;
      }

      const qLower = q.toLowerCase();
      const membersList = asArray(memJson?.data?.members || memJson?.data);
      const matchedMember = membersList.find(m => {
        const full = `${m.first_name || ''} ${m.last_name || ''}`.trim().toLowerCase();
        return full === qLower || full.includes(qLower);
      }) || null;

      // Block banned/suspended members before any check-in write
      if (matchedMember) {
        const restrictedErr = checkMemberRestricted(matchedMember);
        if (restrictedErr) {
          setScanError(restrictedErr);
          return;
        }
      }

      const wlMatches = asArray(wlJson?.data).filter(entry =>
        entry.player_name?.toLowerCase().includes(qLower) &&
        (entry.status === 'waiting' || entry.status === 'called') &&
        !entry.checked_in_at
      );

      let memberCheckedIn = false;
      if (matchedMember) {
        const ciRes = await recordMemberCheckIn(matchedMember.id);
        if (!ciRes.ok) {
          setScanError(ciRes.error);
          return;
        }
        memberCheckedIn = true;
      }

      let wlCheckedGames = [];
      for (const entry of wlMatches) {
        const patchRes = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader },
          body: JSON.stringify({ checked_in_at: new Date().toISOString() })
        });
        if (patchRes.ok) {
          wlCheckedGames.push(`${formatStakesLabel(entry.stakes)} ${String(entry.game_type || '').toUpperCase()}`.trim());
        }
      }
      if (wlCheckedGames.length > 0) broadcastChange('waitlist');

      if (memberCheckedIn || wlCheckedGames.length > 0) {
        const displayName = matchedMember
          ? `${matchedMember.first_name || ''} ${matchedMember.last_name || ''}`.trim()
          : (wlMatches[0]?.player_name || q);
        setCheckinIsWaitlisted(memberCheckedIn || wlCheckedGames.length > 0);
        setSuccessMeta({
          receiptTitle: 'Member Check-In Receipt',
          playerName: titleCase(displayName),
          gamesLabel: wlCheckedGames.join(', '),
        });
        setSuccessMsg(
          wlCheckedGames.length > 0
            ? `${titleCase(displayName)} Checked In!\n${wlCheckedGames.join(', ')}`
            : `${titleCase(displayName)} Checked In!`
        );
        setMode('success');
      } else {
        setNoMatchPrompt({ name: q });
        setScanError('No Matching Member Or Waitlist Entry Found.');
      }
    } catch (err) {
      console.warn('[kiosk.js]', err);
      setScanError('Search Failed. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  };

  // ── CHECK IN BY PHONE (real waitlist + member DB write, zero fake success) ──
  const handlePhoneCheckIn = async () => {
    const q = checkinPhone.replace(/\D/g, '');
    if (!q || q.length < 7 || !venueId) return;
    setSubmitting(true);
    setScanError('');
    setNoMatchPrompt(null);
    try {
      const [wlRes, memRes] = await Promise.all([
        commanderFetch(`/api/commander/waitlist?venue_id=${venueId}`, {
          headers: { 'x-staff-session': staffHeader }
        }),
        commanderFetch(`/api/commander/members?venue_id=${venueId}&search=${encodeURIComponent(q.slice(-10))}&limit=10`, {
          headers: { 'x-staff-session': staffHeader }
        })
      ]);

      const wlJson = wlRes.ok ? await wlRes.json().catch(() => ({})) : {};
      const memJson = memRes.ok ? await memRes.json().catch(() => ({})) : {};

      if (!wlRes.ok && !memRes.ok) {
        setScanError('Check-In Service Temporarily Unavailable. Please See Front Desk.');
        return;
      }

      const last10 = q.slice(-10);
      const membersList = asArray(memJson?.data?.members || memJson?.data);
      const matchedMember = membersList.find(m => {
        const mPhone = String(m.phone || '').replace(/\D/g, '').slice(-10);
        return mPhone && mPhone === last10;
      }) || null;

      if (matchedMember) {
        const restrictedErr = checkMemberRestricted(matchedMember);
        if (restrictedErr) {
          setScanError(restrictedErr);
          return;
        }
      }

      const wlMatches = asArray(wlJson?.data).filter(entry => {
        const entryPhone = String(entry.player_phone || '').replace(/\D/g, '').slice(-10);
        return entryPhone && entryPhone === last10 &&
          (entry.status === 'waiting' || entry.status === 'called') &&
          !entry.checked_in_at;
      });

      let memberCheckedIn = false;
      if (matchedMember) {
        const ciRes = await recordMemberCheckIn(matchedMember.id);
        if (!ciRes.ok) {
          setScanError(ciRes.error);
          return;
        }
        memberCheckedIn = true;
      }

      let wlCheckedGames = [];
      for (const entry of wlMatches) {
        const patchRes = await commanderFetch(`/api/commander/waitlist/${entry.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader },
          body: JSON.stringify({ checked_in_at: new Date().toISOString() })
        });
        if (patchRes.ok) {
          wlCheckedGames.push(`${formatStakesLabel(entry.stakes)} ${String(entry.game_type || '').toUpperCase()}`.trim());
        }
      }
      if (wlCheckedGames.length > 0) broadcastChange('waitlist');

      if (memberCheckedIn || wlCheckedGames.length > 0) {
        const displayName = matchedMember
          ? `${matchedMember.first_name || ''} ${matchedMember.last_name || ''}`.trim()
          : (wlMatches[0]?.player_name || formatPhone(checkinPhone));
        setCheckinIsWaitlisted(true);
        setSuccessMeta({
          receiptTitle: 'Member Check-In Receipt',
          playerName: titleCase(displayName),
          gamesLabel: wlCheckedGames.join(', '),
        });
        setSuccessMsg(
          wlCheckedGames.length > 0
            ? `${titleCase(displayName)} Checked In!\n${wlCheckedGames.join(', ')}`
            : `${titleCase(displayName)} Checked In!`
        );
        setMode('success');
      } else {
        setNoMatchPrompt({ phone: checkinPhone });
        setScanError('No Matching Member Or Waitlist Entry Found.');
      }
    } catch (err) {
      console.warn('[kiosk.js]', err);
      setScanError('Search Failed. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  };

  // ── SCAN CARD -> JOIN WAITLIST (record_visit: false so cancelling doesn't inflate visits) ──
  const handleScanJoinWaitlist = async (overrideCode) => {
    const rawCode = normalizeScanToken(overrideCode !== undefined ? overrideCode : scanQR);
    if (!rawCode || !venueId) return;
    setSubmitting(true);
    setScanError('');
    try {
      const res = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader },
        body: JSON.stringify({ qr_code: rawCode, venue_id: venueId, record_visit: false })
      });
      const json = await res.json().catch(() => ({}));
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
      const memberName = member.name || `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Player';
      setJoinName(memberName);
      setJoinPhone(member.phone ? liveFormatPhone(member.phone) : '');
      fetchGames();
      setMode('join_game');
    } catch (err) {
      console.warn('[kiosk.js]', err);
      setScanError('Scan Failed. Please Enter Your Name Manually.');
    } finally {
      setSubmitting(false);
    }
  };

  // ── JOIN WAITLIST: Submit selected games + surface position, wait time, SMS & status QR ──
  const submitJoinWaitlist = async () => {
    if (!joinName.trim() || selectedGames.length === 0 || !venueId) return;
    setSubmitting(true);
    setScanError('');
    try {
      let successCount = 0;
      let firstCreated = null;
      let lastError = '';
      for (const game of selectedGames) {
        const res = await commanderFetch('/api/commander/waitlist', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader },
          body: JSON.stringify({
            venue_id: venueId,
            game_type: game.game_type,
            stakes: game.stakes,
            player_name: joinName.trim(),
            player_phone: joinPhone.trim() || null,
            signup_method: 'kiosk'
          })
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.success) {
          successCount++;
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
          lastError = extractErrorMsg(json, 'Failed To Join Waitlist');
        }
      }
      if (successCount > 0) {
        const gameList = selectedGames.map(g => g.label).join(', ');
        setCheckinIsWaitlisted(true);
        setSuccessMeta({
          receiptTitle: 'Waitlist Ticket',
          playerName: titleCase(joinName.trim()),
          gamesLabel: gameList,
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
      console.warn('[kiosk.js]', err);
      setToast({ type: 'error', text: 'Action Failed. Please Check Your Connection And Try Again.' });
    } finally {
      setSubmitting(false);
    }
  };

  // ── BUY TIME: Step 1 Scan Member Card ──
  const handleScanBuyTime = async (overrideCode) => {
    const rawCode = normalizeScanToken(overrideCode !== undefined ? overrideCode : scanQR);
    if (!rawCode || !venueId) return;
    setSubmitting(true);
    setScanError('');
    try {
      const res = await commanderFetch('/api/commander/members/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader },
        body: JSON.stringify({ qr_code: rawCode, venue_id: venueId, record_visit: false })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success || !apiData(json).member) {
        setScanError(extractErrorMsg(json, 'Card Not Recognized. Please Scan Again Or See Front Desk.'));
        return;
      }
      const member = apiData(json).member;
      const restrictedErr = checkMemberRestricted(member);
      if (restrictedErr) {
        setScanError(restrictedErr);
        return;
      }
      setBuyTimeMember(member);
      setSelectedMinutes(60);
      setBuyTimeStaffPin('');
      setBuyTimeIntentKey(`kiosk-${member.id}-60-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      // Fetch venue hourly time billing rate for accurate price calculation
      try {
        const sRes = await commanderFetch(`/api/commander/settings?venue_id=${venueId}`);
        if (sRes.ok) {
          const sJson = await sRes.json().catch(() => null);
          const rate = Number(apiData(sJson).time_billing_rate);
          if (Number.isFinite(rate) && rate > 0) setBuyTimeRatePerHour(rate);
        }
      } catch { /* keep default rate */ }
      setMode('buy_time_select');
    } catch (err) {
      console.warn('[kiosk.js]', err);
      setScanError('Scan Failed. Please Try Again.');
    } finally {
      setSubmitting(false);
    }
  };

  kioskWedgeHandlerRef.current = (code) => {
    if (submitting) return;
    setScanQR(code);
    if (mode === 'buy_time_scan') {
      handleScanBuyTime(code);
    } else if (mode === 'scan_join') {
      handleScanJoinWaitlist(code);
    } else if (mode === 'checkin_scan' || mode === 'checkin_pick' || mode === 'home') {
      setMode('checkin_scan');
      handleScanCheckIn(code);
    }
  };

  const buyTimeCalculatedAmount = Math.max(1, Math.round((selectedMinutes / 60) * buyTimeRatePerHour * 100) / 100);

  // ── BUY TIME: Step 2 Confirm Purchase -> POST /api/commander/kiosk/buy-time ──
  const handleConfirmBuyTime = async ({ useMemberCredit = false } = {}) => {
    if (!buyTimeMember?.id || !selectedMinutes) return;
    if (!useMemberCredit && !/^\d{4,8}$/.test(buyTimeStaffPin.trim())) {
      setScanError('Staff Approval PIN (4-8 Digits) Is Required To Complete Purchase.');
      return;
    }
    setSubmitting(true);
    setScanError('');
    try {
      const idempotencyKey = buyTimeIntentKey || `kiosk-${buyTimeMember.id}-${selectedMinutes}`;
      const payload = useMemberCredit
        ? {
            member_id: buyTimeMember.id,
            minutes: selectedMinutes,
            payment_method: 'member_credit',
            use_member_credit: true,
            idempotency_key: idempotencyKey
          }
        : {
            member_id: buyTimeMember.id,
            minutes: selectedMinutes,
            amount: buyTimeCalculatedAmount,
            payment_method: 'kiosk',
            staff_pin: buyTimeStaffPin.trim(),
            idempotency_key: idempotencyKey
          };
      const res = await commanderFetch('/api/commander/kiosk/buy-time', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-staff-session': staffHeader },
        body: JSON.stringify(payload)
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setScanError(extractErrorMsg(json, 'Time Purchase Failed. Please See Front Desk.'));
        return;
      }
      const receipt = apiData(json);
      const displayName = buyTimeMember.first_name || buyTimeMember.name || 'Member';
      setBuyTimeStaffPin('');
      broadcastChange('members');
      broadcastChange('tables');
      setCheckinIsWaitlisted(true);
      setSuccessMeta({
        receiptTitle: 'Time Purchase Receipt',
        playerName: titleCase(displayName),
        amountPaid: useMemberCredit ? 0 : buyTimeCalculatedAmount,
        timeReceipt: {
          minutesAdded: receipt.minutes_added || selectedMinutes,
          newBalance: receipt.new_balance ?? ((buyTimeMember.time_balance_minutes || 0) + selectedMinutes),
          addedToSeat: !!receipt.added_to_active_session
        }
      });
      setSuccessMsg(
        receipt.added_to_active_session
          ? `${titleCase(displayName)} - +${selectedMinutes} Min Added To Active Seat!`
          : `${titleCase(displayName)} - +${selectedMinutes} Min Added To Card!`
      );
      setMode('success');
    } catch (err) {
      console.warn('[kiosk.js]', err);
      setScanError('Purchase Failed. Please See Front Desk.');
    } finally {
      setSubmitting(false);
    }
  };

  const haptic = () => {
    try { if (navigator.vibrate) navigator.vibrate(15); } catch { /* ignore */ }
  };

  const handleLangChange = (nextLang) => {
    haptic();
    setLang(setCommanderLang(nextLang));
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
    ? `${origin}/commander/waitlist/status/${successMeta.statusId}${successMeta.statusToken ? `?k=${successMeta.statusToken}` : ''}`
    : '';
  const statusQrImg = useQrImage(statusQrUrl);

  if (!sessionChecked) return (
    <div style={{ minHeight: 'var(--commander-public-viewport, 100vh)', background: '#040D18', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <SEOHead title="Player Kiosk | Club Commander" description="Self-Service Player Check-In, Waitlist Registration, And Time Purchase Kiosk." noindex={true} />
      <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" aria-label="Loading Kiosk" />
    </div>
  );

  if (staffMissing) return (
    <div style={{ minHeight: 'var(--commander-public-viewport, 100vh)', background: '#040D18', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, color: '#F2F7FF', padding: 24, textAlign: 'center' }}>
      <SEOHead title="Commander - Kiosk" description="Club Commander Poker Room Kiosk." noindex={true} />
      <AlertTriangle style={{ width: 44, height: 44, color: '#F2F7FF' }} />
      <span style={{ fontSize: 20, fontWeight: 700 }}>Staff Sign-In Required</span>
      <span style={{ fontSize: 15, color: '#BDD0E2', maxWidth: 360 }}>This Kiosk Must Be Started From A Signed-In Staff Session Before Players Can Check In.</span>
      <SatinButton variant="primary" onClick={() => router.push('/commander/login')} style={{ padding: '10px 24px', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 600 }}>Go To Staff Sign-In</SatinButton>
    </div>
  );

  if (loadError) return (
    <div style={{ minHeight: 'var(--commander-public-viewport, 100vh)', background: '#040D18', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12, color: '#F2F7FF' }}>
      <span style={{ fontSize: 18 }}>{loadError}</span>
      <SatinButton variant="primary" onClick={() => setLoadError(null)} style={{ padding: '8px 20px', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' }}>Dismiss</SatinButton>
    </div>
  );

  const displayVenueName = venueName || (clubName && clubName !== 'Poker Room' ? clubName : '');


  return (
    <>
      {kioskLocked && unlockPrompt && (
        <div role="dialog" aria-modal="true" aria-label="Unlock Kiosk" className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 p-4">
          <form
            className="w-full max-w-xs rounded-2xl border border-[#2A4560] bg-[#0A1829] p-5 text-center"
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
              <button type="button" onClick={() => { setUnlockPrompt(false); setUnlockPin(''); setUnlockError(''); }} className="flex-1 h-11 rounded-xl border border-[#2A4560] text-[#BDD0E2] font-semibold">Cancel</button>
              <SatinButton variant="primary" type="submit" disabled={unlockBusy || unlockPin.length < 4} className="flex-1 h-11 rounded-xl text-white font-semibold disabled:opacity-50">Unlock</SatinButton>
            </div>
          </form>
        </div>
      )}
      <SEOHead
        title={displayVenueName ? `${displayVenueName} - Player Kiosk | Club Commander` : 'Player Kiosk | Club Commander'}
        description="Self-Service Player Check-In, Waitlist Registration, And Time Purchase Kiosk."
        noindex={true}
      />
      <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans flex flex-col items-center justify-center p-0" style={{ overflow: 'hidden' }}>

        {/* Top-Right Hardware Controls (NFC + Thermal Printer) & EN / ES Language Toggle */}
        <div
          style={{
            position: 'fixed', top: 'calc(var(--app-header-height, clamp(58px, 10.2vw, 168px)) + 12px)', right: '20px', zIndex: 40,
            display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end',
          }}
        >
          {nfcSupported && (
            <span
              className={`px-3 py-2 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 ${
                nfcListening
                  ? 'bg-[#1054AE]/20 border-[#1054AE] text-[#F2F7FF]'
                  : 'bg-[#0A1829] border-[#1054AE]/60 text-[#F2F7FF]'
              }`}
            >
              <Nfc className="w-3.5 h-3.5" aria-hidden="true" />
              {nfcListening ? 'NFC Listening...' : 'NFC Ready'}
            </span>
          )}

          {directPrintSupported && (
            <SatinButton variant={thermalConnected ? 'primary' : 'secondary'}
              type="button"
              onClick={handleToggleThermalPrinter}
              disabled={thermalBusy}
              className={`px-3 py-2 rounded-xl text-xs font-bold border inline-flex items-center gap-1.5 disabled:opacity-50 ${
                thermalConnected
                  ? 'border-[#1054AE]/60 text-[#F2F7FF]'
                  : 'border-[#445E77] text-[#F2F7FF]'
              }`}
            >
              {thermalBusy
                ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                : <Printer className="w-3.5 h-3.5" aria-hidden="true" />}
              {thermalConnected ? 'Thermal Printer Ready' : 'Thermal Printer'}
            </SatinButton>
          )}

          <div
            role="group"
            aria-label="Language Selector"
            style={{
              display: 'flex', alignItems: 'center', gap: '4px',
              background: '#0A1829', border: '1px solid #445E77',
              borderRadius: '12px', padding: '4px'
            }}
          >
            {['en', 'es'].map(code => (
              <SatinButton variant={lang === code ? 'primary' : 'secondary'}
                key={code}
                type="button"
                onClick={() => handleLangChange(code)}
                aria-pressed={lang === code}
                style={{ padding: '6px 12px', borderRadius: '8px', fontSize: '13px', fontWeight: 700, cursor: 'pointer', border: lang === code ? '1px solid #1054AE' : '1px solid transparent', color: lang === code ? '#F2F7FF' : '#9FB3C8' }}
              >
                {code.toUpperCase()}
              </SatinButton>
            ))}
          </div>
        </div>

        {/* ===== HOME ATTRACT SCREEN ===== */}
        {mode === 'home' && (
          <div className="cmd-kiosk-home">
            {/* Room announcements published to TVs, Kiosk & Dealer Tablets (QA wave 2 A23) */}
            {venueId && <RoomAnnouncementBanner venueId={venueId} headers={announcementHeaders} />}
            <section className="sd-panel cmd-kiosk-welcome" aria-labelledby="kiosk-welcome-title">
              {logoUrl && (
                <img
                  src={logoUrl}
                  alt={displayVenueName || 'Club Logo'}
                  className="w-20 h-20 rounded-2xl object-contain mx-auto mb-3 bg-white/5 p-2 border border-[#445E77]/60"
                />
              )}
              {displayVenueName && (
                <p className="text-sm font-bold uppercase tracking-widest text-[#F2F7FF] mb-1 text-center">
                  {displayVenueName}
                </p>
              )}
              <h1 id="kiosk-welcome-title" className="cmd-kiosk-welcome__title">{t(lang, 'welcome', 'Welcome')}</h1>
              <p className="cmd-kiosk-welcome__sub">{t(lang, 'tapToStart', 'Tap An Option To Get Started')}</p>
              <div className="cmd-kiosk-welcome__actions">
                <button type="button" className="sd-button sd-primary cmd-kiosk-action" onClick={() => { haptic(); setScanError(''); setNoMatchPrompt(null); setIdQuickFillOpen(false); setMode('checkin_pick'); }}>
                  <UserCheck size={28} aria-hidden="true" /> {t(lang, 'checkIn', 'Check In')}
                </button>
                <button type="button" className="sd-button sd-primary cmd-kiosk-action" onClick={() => { haptic(); fetchGames(); setScanError(''); setIdQuickFillOpen(false); setMode('join_name'); }}>
                  <Users size={28} aria-hidden="true" /> {t(lang, 'joinWaitlist', 'Join Waitlist')}
                </button>
                <button type="button" className="sd-button sd-primary cmd-kiosk-action" onClick={() => { haptic(); setScanQR(''); setScanError(''); setBuyTimeMember(null); setMode('buy_time_scan'); }}>
                  <Timer size={28} aria-hidden="true" /> {t(lang, 'buyTime', 'Add Time / Buy Hours')}
                </button>
                <button type="button" className="sd-button cmd-kiosk-action" onClick={() => { haptic(); setShowNewMemberPopup(true); }}>
                  <Plus size={28} aria-hidden="true" /> {t(lang, 'newMember', 'New Member')}
                </button>
              </div>
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <SatinButton variant="primary"
                  type="button"
                  onClick={() => {
                    haptic();
                    setMode('tournaments');
                  }}
                  className="w-full py-3.5 px-4 rounded-xl text-sm font-bold border border-[#1054AE]/60 text-[#F2F7FF] hover:bg-[#132A42] inline-flex items-center justify-center gap-2 transition-colors"
                >
                  Tournament Self-Registration
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="lg"
                  onClick={() => {
                    haptic();
                    setScanError('');
                    setMode('comps');
                  }}
                  className="w-full min-h-[48px] justify-center gap-2 text-sm font-bold"
                >
                  <Gift className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
                  Redeem Comps
                </SatinButton>
              </div>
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

        {/* ===== KIOSK TOURNAMENT SELF-REGISTRATION ===== */}
        {mode === 'tournaments' && (
          <div className="w-full max-w-3xl px-4 sm:px-6 py-8">
            <KioskTournamentPanel
              venueId={venueId}
              onBack={() => setMode('home')}
            />
          </div>
        )}

        {/* ===== KIOSK COMP REDEMPTION SELF-SERVICE ===== */}
        {mode === 'comps' && (
          <div className="w-full max-w-3xl px-4 sm:px-6 py-8">
            <KioskCompRedemptionPanel
              venueId={venueId}
              staffHeader={staffHeader}
              venueName={displayVenueName}
              onBack={reset}
            />
          </div>
        )}

        {/* ===== NEW MEMBER POPUP ===== */}
        {showNewMemberPopup && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="New Player Sign-Up"
            style={{
              position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              zIndex: 100, padding: '24px'
            }}
          >
            <div
              className="cmd-device-sheet cmd-device-form-sheet"
              onClick={e => e.stopPropagation()}
              style={{
                border: '1px solid #4b6983',
                borderRadius: '20px', padding: '28px 22px', maxWidth: '460px',
                width: '100%', textAlign: 'center', position: 'relative',
                scrollPaddingBlock: '1rem'
              }}
            >
              <button
                type="button"
                aria-label="Close"
                onClick={() => setShowNewMemberPopup(false)}
                className="cmd-device-close"
                style={{
                  position: 'absolute', top: '16px', right: '16px',
                  borderRadius: '50%',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  cursor: 'pointer', color: '#BDD0E2'
                }}
              >
                <X className="w-5 h-5" />
              </button>

              <div style={{
                width: '56px', height: '56px', borderRadius: '50%',
                background: 'var(--sd-cobalt, #1054AE)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                margin: '0 auto 12px'
              }}>
                <Users className="w-7 h-7 text-white" />
              </div>

              <KioskSelfSignup
                venueId={venueId}
                staffHeader={staffHeader}
                venueName={displayVenueName}
                onClose={() => setShowNewMemberPopup(false)}
              />
            </div>
          </div>
        )}

        {/* ===== INTERACTIVE MODES ===== */}
        {mode !== 'home' && mode !== 'tournaments' && mode !== 'comps' && (
          <div className="w-full max-w-md mx-auto p-6" style={{ minHeight: 'var(--commander-public-viewport, 100vh)', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>

            {/* Top-Left Back To Home Button */}
            <SatinButton variant="secondary"
              type="button"
              onClick={reset}
              style={{ position: 'fixed', top: '20px', left: '20px', border: '1px solid #445E77', borderRadius: '12px', padding: '12px 18px', color: '#F2F7FF', fontSize: '15px', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', zIndex: 50 }}
            >
              <ArrowLeft className="w-4 h-4" /> {t(lang, 'home', 'Home')}
            </SatinButton>

            {/* ===== CHECK-IN: 3-Option Picker ===== */}
            {mode === 'checkin_pick' && (
              <div className="w-full max-w-md space-y-5">
                <div className="text-center mb-2">
                  <div className="w-20 h-20 rounded-full bg-[#0C55C0]/20 flex items-center justify-center mx-auto mb-4">
                    <UserCheck className="w-10 h-10 text-[#F2F7FF]" />
                  </div>
                  <h2 className="text-3xl font-bold text-white mb-2">{t(lang, 'checkIn', 'Check In')}</h2>
                  <p className="text-[#BDD0E2] text-base">{t(lang, 'chooseCheckIn', 'Choose How You Would Like To Check In')}</p>
                </div>

                <SatinButton variant="primary"
                  type="button"
                  onClick={() => { haptic(); setScanQR(''); setScanError(''); setMode('checkin_scan'); }}
                  className="w-full py-6 rounded-2xl border-2 border-[#1054AE] text-[#F2F7FF] text-xl font-semibold active:bg-[#132A42] flex items-center justify-center gap-4"
                >
                  <QrCode className="w-7 h-7 text-[#F2F7FF]" />
                  {t(lang, 'scanPlayerCard', 'Scan Player Card')}
                </SatinButton>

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
              </div>
            )}

            {/* ===== CHECK-IN: Scan Card ===== */}
            {mode === 'checkin_scan' && (
              <div className="w-full max-w-md space-y-4">
                <div className="text-center mb-2">
                  <div className="w-20 h-20 rounded-full bg-[#0C55C0]/20 flex items-center justify-center mx-auto mb-3">
                    <QrCode className="w-10 h-10 text-[#F2F7FF]" />
                  </div>
                  <h2 className="text-2xl font-bold text-white mb-1">Scan Your Player Card</h2>
                  <p className="text-[#BDD0E2] text-sm">Hold Your Card QR Code Up To The Scanner Or Enter Card Number</p>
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
                      onClick={() => startCameraScan((val) => handleScanCheckIn(val))}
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

                <input
                  type="text"
                  value={scanQR}
                  onChange={e => setScanQR(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleScanCheckIn(e.currentTarget.value); } }}
                  placeholder="Scan QR Or Enter Member Number..."
                  autoFocus
                  className="w-full bg-[#132A42] border-2 border-[#1054AE]/50 rounded-xl px-5 py-4 text-white text-lg text-center placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                />

                <SatinButton variant="primary"
                  type="button"
                  onClick={() => handleScanCheckIn()}
                  disabled={!scanQR.trim() || submitting}
                  className="w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <UserCheck className="w-6 h-6" />}
                  Check In
                </SatinButton>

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
                  Other Check-In Options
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
                  <h2 className="text-2xl font-bold text-white mb-1">{t(lang, 'checkInByName', 'Check In By Name')}</h2>
                  <p className="text-[#BDD0E2] text-sm">Enter Your First And Last Name</p>
                </div>

                {/* Driver's License / ID Quick-Fill (AAMVA) */}
                {!idQuickFillOpen ? (
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => { haptic(); setIdRawInput(''); setIdQuickFillOpen(true); }}
                    className="w-full py-3 rounded-xl border border-[#1054AE]/60 text-[#F2F7FF] text-sm font-semibold active:bg-[#132A42] flex items-center justify-center gap-2"
                  >
                    <CreditCard className="w-4 h-4" />
                    {t(lang, 'scanDriversLicense', "Scan Driver's License / ID")}
                  </SatinButton>
                ) : (
                  <div className="rounded-xl bg-[#0A1829] border border-[#1054AE]/60 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                        {t(lang, 'idQuickFillTitle', 'ID Barcode Quick-Fill')}
                      </span>
                      <button
                        type="button"
                        onClick={() => { setIdQuickFillOpen(false); setIdRawInput(''); }}
                        aria-label="Close ID Quick-Fill"
                        className="text-[#9FB3C8] p-1"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <p className="text-xs text-[#BDD0E2]">{t(lang, 'idQuickFillHint', 'Scan Back Of ID With USB Scanner Or Paste Barcode')}</p>
                    <textarea
                      rows={2}
                      value={idRawInput}
                      onChange={e => setIdRawInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey && (idRawInput.includes('DCS') || idRawInput.includes('DAC') || idRawInput.includes('DAA'))) {
                          e.preventDefault();
                          handleApplyAamva(idRawInput, 'checkin');
                        }
                      }}
                      placeholder="Scan Or Paste PDF417 ID Barcode..."
                      autoFocus
                      className="w-full bg-[#040D18] border border-[#445E77] rounded-lg px-3 py-2 text-white text-xs font-mono placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                    />
                    <div className="flex gap-2">
                      <SatinButton variant="primary"
                        type="button"
                        onClick={() => handleApplyAamva(idRawInput, 'checkin')}
                        disabled={!idRawInput.trim()}
                        className="flex-1 py-2 rounded-lg text-white text-xs font-bold disabled:opacity-50"
                      >
                        {t(lang, 'applyId', 'Apply ID')}
                      </SatinButton>
                      <SatinButton variant="secondary"
                        type="button"
                        onClick={() => { setIdQuickFillOpen(false); setIdRawInput(''); }}
                        className="px-4 py-2 rounded-lg text-[#BDD0E2] text-xs font-semibold"
                      >
                        {t(lang, 'cancel', 'Cancel')}
                      </SatinButton>
                    </div>
                  </div>
                )}

                <input
                  type="text"
                  value={checkinName}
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
                  className="w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <UserCheck className="w-6 h-6" />}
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
                          onClick={() => setShowNewMemberPopup(true)}
                          className="flex-1 py-2.5 rounded-lg text-[#F2F7FF] text-sm font-semibold"
                        >
                          See Front Desk
                        </SatinButton>
                      </div>
                    )}
                  </div>
                )}

                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => setMode('checkin_pick')}
                  className="w-full py-4 rounded-2xl border border-[#445E77] text-[#F2F7FF] text-base font-semibold active:bg-[#132A42]"
                >
                  Other Check-In Options
                </SatinButton>
              </div>
            )}

            {/* ===== CHECK-IN: Search By Phone (With Touch Keypad) ===== */}
            {mode === 'checkin_phone' && (
              <div className="w-full max-w-md space-y-3">
                <div className="text-center mb-1">
                  <div className="w-16 h-16 rounded-full bg-[#0C55C0]/20 flex items-center justify-center mx-auto mb-2">
                    <Phone className="w-8 h-8 text-[#F2F7FF]" />
                  </div>
                  <h2 className="text-2xl font-bold text-white mb-1">Check In By Phone</h2>
                  <p className="text-[#BDD0E2] text-sm">Enter The Phone Number On Your Account</p>
                </div>

                <input
                  type="tel"
                  inputMode="numeric"
                  value={checkinPhone}
                  onChange={e => setCheckinPhone(liveFormatPhone(e.target.value))}
                  onKeyDown={e => { if (e.key === 'Enter') handlePhoneCheckIn(); }}
                  placeholder="555-123-4567"
                  className="w-full bg-[#132A42] border-2 border-[#1054AE]/50 rounded-xl px-5 py-4 text-white text-2xl font-mono text-center placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                />

                <NumericKeypad value={checkinPhone} onChange={setCheckinPhone} />

                <SatinButton variant="primary"
                  type="button"
                  onClick={handlePhoneCheckIn}
                  disabled={checkinPhone.replace(/\D/g, '').length < 7 || submitting}
                  className="w-full py-4 rounded-2xl text-white text-xl font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <UserCheck className="w-6 h-6" />}
                  Check In
                </SatinButton>

                {scanError && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-4 text-center space-y-3">
                    <p className="text-[#EF4444] text-sm font-semibold">{scanError}</p>
                    {noMatchPrompt && (
                      <SatinButton variant="primary"
                        type="button"
                        onClick={() => {
                          setJoinPhone(noMatchPrompt.phone || '');
                          setScanError('');
                          setNoMatchPrompt(null);
                          fetchGames();
                          setMode('join_name');
                        }}
                        className="w-full py-2.5 rounded-lg text-white text-sm font-semibold"
                      >
                        Join Waitlist Instead
                      </SatinButton>
                    )}
                  </div>
                )}

                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => setMode('checkin_pick')}
                  className="w-full py-3.5 rounded-2xl border border-[#445E77] text-[#F2F7FF] text-base font-semibold active:bg-[#132A42]"
                >
                  Other Check-In Options
                </SatinButton>
              </div>
            )}

            {/* ===== BUY TIME: Step 1 Scan Card ===== */}
            {mode === 'buy_time_scan' && (
              <div className="w-full max-w-md space-y-4">
                <div className="text-center mb-2">
                  <div className="w-20 h-20 rounded-full bg-[#1054AE]/15 flex items-center justify-center mx-auto mb-3">
                    <Timer className="w-10 h-10 text-[#F2F7FF]" />
                  </div>
                  <h2 className="text-2xl font-bold text-white mb-1">Add Time / Buy Hours</h2>
                  <p className="text-[#BDD0E2] text-sm">Scan Your Player Card Or Enter Your Member Number</p>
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
                      onClick={() => startCameraScan((val) => handleScanBuyTime(val))}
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
                          else startNfcTap((val) => handleScanBuyTime(val));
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
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleScanBuyTime(e.currentTarget.value); } }}
                  placeholder="Scan QR Or Enter Member Number..."
                  autoFocus
                  className="w-full bg-[#132A42] border-2 border-[#1054AE]/50 rounded-xl px-5 py-4 text-white text-lg text-center placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                />

                <SatinButton variant="primary"
                  type="button"
                  onClick={() => handleScanBuyTime()}
                  disabled={!scanQR.trim() || submitting}
                  className="w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#0A4AA8] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <ChevronRight className="w-6 h-6" />}
                  Continue
                </SatinButton>

                {scanError && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-4 text-center">
                    <p className="text-[#EF4444] text-sm font-semibold">{scanError}</p>
                  </div>
                )}
              </div>
            )}

            {/* ===== BUY TIME: Step 2 Select Package ===== */}
            {mode === 'buy_time_select' && buyTimeMember && (
              <div className="w-full max-w-md space-y-5">
                <div className="text-center">
                  <div className="w-16 h-16 rounded-full bg-[#1054AE]/15 flex items-center justify-center mx-auto mb-3">
                    <Timer className="w-8 h-8 text-[#F2F7FF]" />
                  </div>
                  <h2 className="text-2xl font-bold text-white">
                    {titleCase(`${buyTimeMember.first_name || ''} ${buyTimeMember.last_name || ''}`.trim() || buyTimeMember.name || 'Member')}
                  </h2>
                  <p className="text-sm text-[#BDD0E2] mt-1">
                    Current Time Balance: <span className="text-[#F2F7FF] font-bold">{buyTimeMember.time_balance_minutes || 0} Min</span>
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {TIME_PACKAGES.map(pkg => {
                    const active = selectedMinutes === pkg.minutes;
                    return (
                      <SatinButton variant={active ? 'primary' : 'secondary'}
                        key={pkg.minutes}
                        type="button"
                        onClick={() => {
                          haptic();
                          setSelectedMinutes(pkg.minutes);
                          setBuyTimeIntentKey(`kiosk-${buyTimeMember?.id || 'm'}-${pkg.minutes}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
                        }}
                        className={`py-5 rounded-2xl text-center border-2 ${active
                          ? 'border-[#1054AE] text-white'
                          : 'border-[#445E77] text-[#F2F7FF]'
                          }`}
                      >
                        <p className="text-xl font-bold">{pkg.label}</p>
                        <p className="text-xs text-[#BDD0E2] mt-1">
                          {pkg.sub} · ${(Math.round((pkg.minutes / 60) * buyTimeRatePerHour * 100) / 100).toFixed(2)}
                        </p>
                      </SatinButton>
                    );
                  })}
                </div>

                {/* Staff Cashier PIN Approval Gate (prevents unpaid self-service time minting) */}
                <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-[#BDD0E2] font-semibold">Amount Due</span>
                    <span className="text-xl font-black text-[#F2F7FF] font-mono">
                      ${buyTimeCalculatedAmount.toFixed(2)}
                    </span>
                  </div>
                  <label className="text-xs text-[#BDD0E2] font-semibold block">
                    Cashier / Staff Approval PIN (Required After Collecting Payment)
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    value={buyTimeStaffPin}
                    onChange={e => setBuyTimeStaffPin(e.target.value.replace(/\D/g, ''))}
                    placeholder="Enter Staff PIN..."
                    autoComplete="off"
                    className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-4 py-3 text-white text-lg font-mono text-center tracking-widest placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                  />
                </div>

                {scanError && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-4 text-center">
                    <p className="text-[#EF4444] text-sm font-semibold">{scanError}</p>
                  </div>
                )}

                <SatinButton variant="primary"
                  type="button"
                  onClick={() => handleConfirmBuyTime({ useMemberCredit: false })}
                  disabled={submitting || buyTimeStaffPin.trim().length < 4}
                  className="w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#22558D] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {submitting ? <Loader2 className="w-6 h-6 animate-spin" /> : <CheckCircle2 className="w-6 h-6" />}
                  Confirm +{selectedMinutes} Min (${buyTimeCalculatedAmount.toFixed(2)})
                </SatinButton>

                {(buyTimeMember?.time_balance_minutes || 0) >= selectedMinutes && (
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => handleConfirmBuyTime({ useMemberCredit: true })}
                    disabled={submitting}
                    className="w-full py-3.5 rounded-2xl border border-[#1054AE] text-[#F2F7FF] text-sm font-bold active:bg-[#0C55C0]/40 disabled:opacity-50"
                  >
                    Transfer +{selectedMinutes} Min From Prepaid Card Balance ({buyTimeMember.time_balance_minutes}m Available)
                  </SatinButton>
                )}
              </div>
            )}

            {/* ===== SCAN CARD MODE (JOIN WAITLIST) ===== */}
            {mode === 'scan_join' && (
              <div className="w-full max-w-md space-y-4">
                <div className="text-center mb-2">
                  <div className="w-20 h-20 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto mb-3">
                    <QrCode className="w-10 h-10 text-[#F2F7FF]" />
                  </div>
                  <h2 className="text-2xl font-bold text-white mb-1">Scan Card To Join</h2>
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
                  {submitting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Users className="w-6 h-6" />}
                  Continue To Game Select
                </SatinButton>

                {scanError && (
                  <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-4 text-center">
                    <p className="text-[#EF4444] text-sm font-semibold">{scanError}</p>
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
                <h2 className="text-2xl font-bold text-white text-center mb-1">{t(lang, 'joinWaitlist', 'Join Waitlist')}</h2>

                <div className="grid grid-cols-2 gap-2.5">
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => { setScanQR(''); setScanError(''); setIdQuickFillOpen(false); setMode('scan_join'); }}
                    className="py-3.5 px-3 rounded-2xl border-2 border-[#1054AE] text-[#F2F7FF] text-sm font-semibold active:bg-[#132A42] flex items-center justify-center gap-2"
                  >
                    <QrCode className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                    <span>{t(lang, 'scanPlayerCard', 'Scan Player Card')}</span>
                  </SatinButton>
                  <SatinButton variant="primary"
                    type="button"
                    onClick={() => { haptic(); setIdRawInput(''); setIdQuickFillOpen(v => !v); }}
                    className="py-3.5 px-3 rounded-2xl border-2 border-[#1054AE] text-[#F2F7FF] text-sm font-semibold active:bg-[#132A42] flex items-center justify-center gap-2"
                  >
                    <CreditCard className="w-5 h-5 text-[#F2F7FF] flex-shrink-0" />
                    <span>{t(lang, 'scanId', 'Scan ID')}</span>
                  </SatinButton>
                </div>

                {/* Driver's License / ID Quick-Fill (AAMVA) Panel */}
                {idQuickFillOpen && (
                  <div className="rounded-xl bg-[#0A1829] border border-[#1054AE]/60 p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
                        {t(lang, 'idQuickFillTitle', 'ID Barcode Quick-Fill')}
                      </span>
                      <button
                        type="button"
                        onClick={() => { setIdQuickFillOpen(false); setIdRawInput(''); }}
                        aria-label="Close ID Quick-Fill"
                        className="text-[#9FB3C8] p-1"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <p className="text-xs text-[#BDD0E2]">{t(lang, 'idQuickFillHint', 'Scan Back Of ID With USB Scanner Or Paste Barcode')}</p>
                    <textarea
                      rows={2}
                      value={idRawInput}
                      onChange={e => setIdRawInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey && (idRawInput.includes('DCS') || idRawInput.includes('DAC') || idRawInput.includes('DAA'))) {
                          e.preventDefault();
                          handleApplyAamva(idRawInput, 'join');
                        }
                      }}
                      placeholder="Scan Or Paste PDF417 ID Barcode..."
                      autoFocus
                      className="w-full bg-[#040D18] border border-[#445E77] rounded-lg px-3 py-2 text-white text-xs font-mono placeholder-[#BDD0E2]/50 focus:outline-none focus:border-[#1054AE]"
                    />
                    <div className="flex gap-2">
                      <SatinButton variant="primary"
                        type="button"
                        onClick={() => handleApplyAamva(idRawInput, 'join')}
                        disabled={!idRawInput.trim()}
                        className="flex-1 py-2 rounded-lg text-white text-xs font-bold disabled:opacity-50"
                      >
                        {t(lang, 'applyId', 'Apply ID')}
                      </SatinButton>
                      <SatinButton variant="secondary"
                        type="button"
                        onClick={() => { setIdQuickFillOpen(false); setIdRawInput(''); }}
                        className="px-4 py-2 rounded-lg text-[#BDD0E2] text-xs font-semibold"
                      >
                        {t(lang, 'cancel', 'Cancel')}
                      </SatinButton>
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-3">
                  <div className="flex-1 h-px bg-[#445E77]/60" />
                  <span className="text-xs text-[#BDD0E2]">{t(lang, 'orEnterManually', 'Or Enter Manually')}</span>
                  <div className="flex-1 h-px bg-[#445E77]/60" />
                </div>

                <div>
                  <label className="text-sm text-[#BDD0E2] mb-1 block">{t(lang, 'yourName', 'Your Name *')}</label>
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
                  <label className="text-sm text-[#BDD0E2] mb-1 block">{t(lang, 'mobilePhone', 'Mobile Phone (For SMS Seat Alert)')}</label>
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
                  className="w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#22558D] disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <ChevronRight className="w-6 h-6" />
                  {t(lang, 'nextSelectGame', 'Next - Select Game')}
                </SatinButton>
              </div>
            )}

            {/* ===== JOIN WAITLIST: Select Game(s) ===== */}
            {mode === 'join_game' && (
              <div className="w-full max-w-md space-y-4">
                <h2 className="text-2xl font-bold text-white text-center mb-1">{t(lang, 'selectGame', 'Select Game')}</h2>
                <p className="text-center text-[#BDD0E2] text-sm mb-2">
                  Joining As <span className="text-white font-bold">{titleCase(joinName)}</span>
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
                    <p className="text-lg font-bold text-white">No Games Currently Spread</p>
                    <p className="text-sm text-[#BDD0E2] mt-2">Please Check With The Floor For Today&apos;s Games.</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3 max-h-[50vh] overflow-y-auto pr-1">
                    {availableGames.map(g => {
                      const isSelected = selectedGames.some(s => s.label === g.label);
                      return (
                        <SatinButton variant="primary"
                          key={g.label}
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
                          <p className="text-lg font-bold">{g.label}</p>
                          <p className="text-xs text-[#BDD0E2] mt-1">
                            {g.running_tables > 0 ? `${g.running_tables} Running` : 'Interest List'}
                            {g.waiting_count > 0 ? ` · ${g.waiting_count} Waiting` : ''}
                          </p>
                          {isSelected && (
                            <p className="text-xs font-bold text-[#F2F7FF] mt-1 flex items-center justify-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Selected
                            </p>
                          )}
                        </SatinButton>
                      );
                    })}
                  </div>
                )}

                {selectedGames.length > 0 && (
                  <SatinButton variant="primary"
                    type="button"
                    onClick={submitJoinWaitlist}
                    disabled={submitting}
                    className="w-full py-5 rounded-2xl text-white text-xl font-semibold active:bg-[#22558D] disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {submitting ? <Loader2 className="w-6 h-6 animate-spin" /> : <Plus className="w-6 h-6" />}
                    Join {selectedGames.length} Waitlist{selectedGames.length > 1 ? 's' : ''}
                  </SatinButton>
                )}

                <button
                  type="button"
                  onClick={() => setMode('join_name')}
                  className="w-full py-3 rounded-xl bg-transparent text-[#BDD0E2] text-base active:text-white"
                >
                  Back To Name
                </button>
              </div>
            )}

            {/* ===== SUCCESS ===== */}
            {mode === 'success' && (
              <div className="w-full max-w-md text-center space-y-5">
                <div className="w-24 h-24 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-12 h-12 text-[#F2F7FF]" />
                </div>
                <h2 className="text-2xl font-bold text-white whitespace-pre-line">{successMsg}</h2>

                {/* Waitlist Queue Position + SMS + Status QR */}
                {successMeta && !successMeta.timeReceipt && (
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-4 space-y-3">
                    {(successMeta.position || successMeta.estimatedWait) && (
                      <div className="flex items-center justify-center gap-6">
                        {successMeta.position && (
                          <div>
                            <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">{t(lang, 'yourPosition', 'Your Position')}</p>
                            <p className="text-3xl font-bold text-[#F2F7FF]">#{successMeta.position}</p>
                          </div>
                        )}
                        {successMeta.estimatedWait && (
                          <div>
                            <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">{t(lang, 'estimatedWait', 'Estimated Wait')}</p>
                            <p className="text-3xl font-bold text-[#F2F7FF]">~{successMeta.estimatedWait}m</p>
                          </div>
                        )}
                      </div>
                    )}
                    {successMeta.smsSent && (
                      <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/30 text-xs font-semibold text-[#F2F7FF]">
                        <MessageSquare className="w-3.5 h-3.5" /> SMS Seat Alerts Enabled
                      </div>
                    )}
                    {statusQrImg && (
                      <div className="pt-2">
                        <div className="bg-white p-2 rounded-xl inline-block">
                          <img src={statusQrImg} alt="Track Live Waitlist Position QR Code" className="w-28 h-28 block" />
                        </div>
                        <p className="text-xs text-[#BDD0E2] mt-2">Scan To Track Your Live Position On Your Phone</p>
                      </div>
                    )}
                  </div>
                )}

                {/* Buy-Time Receipt */}
                {successMeta?.timeReceipt && (
                  <div className="bg-[#0A1829] border border-[#1054AE]/40 rounded-2xl p-4 space-y-1">
                    <p className="text-sm text-[#BDD0E2]">
                      {successMeta.timeReceipt.addedToSeat
                        ? 'Minutes Added Directly To Your Active Table Clock'
                        : `New Time Balance: ${successMeta.timeReceipt.newBalance} Min`}
                    </p>
                  </div>
                )}

                {!checkinIsWaitlisted && (
                  <div className="bg-[#0A1829] border border-[#1054AE]/40 rounded-2xl p-4">
                    <div className="flex items-center justify-center gap-2 mb-1">
                      <AlertTriangle className="w-5 h-5 text-[#F2F7FF]" />
                      <p className="text-base font-semibold text-[#F2F7FF]">Not A Member Yet?</p>
                    </div>
                    <p className="text-[#F2F7FF] text-sm">
                      Tap New Member On The Home Screen To Register, Or See <span className="text-[#F2F7FF] font-bold">{displayVenueName || 'Venue'}</span> Staff.
                    </p>
                  </div>
                )}

                <p className="text-[#BDD0E2] text-sm">{t(lang, 'autoResetNotice', 'This Screen Will Reset Automatically')}</p>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <SatinButton variant="primary"
                    type="button"
                    onClick={handlePrintKioskReceipt}
                    disabled={printingReceipt}
                    className="px-6 py-4 rounded-xl border border-[#1054AE]/50 text-[#F2F7FF] text-base font-semibold active:bg-[#0A4AA8] inline-flex items-center gap-2 disabled:opacity-50"
                  >
                    {printingReceipt ? <Loader2 className="w-5 h-5 animate-spin" /> : <Printer className="w-5 h-5" />}
                    {thermalConnected ? 'Print Thermal Receipt' : 'Print Receipt'}
                  </SatinButton>
                  <SatinButton variant="secondary"
                    type="button"
                    onClick={reset}
                    className="px-10 py-4 rounded-xl border border-[#445E77] text-[#F2F7FF] text-lg font-semibold active:bg-[#1B3753]"
                  >
                    {t(lang, 'done', 'Done')}
                  </SatinButton>
                </div>
              </div>
            )}

          </div>
        )}

        {/* Branding */}
        <div className="fixed bottom-4 right-6">
          <p className="text-[#93A9C0] text-xs">Powered By Smarter.Poker</p>
        </div>
      </div>

      {/* TOAST */}
      {toast && (
        <div style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          padding: '12px 20px', borderRadius: 12,
          background: toast.type === 'success' ? '#1054AE' : '#EF4444',
          color: '#fff', fontSize: 13, fontWeight: 600,
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
          display: 'flex', alignItems: 'center', gap: 8, maxWidth: 360
        }}>
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} style={{
            background: 'none', border: 'none', color: '#fff',
            cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 8
          }}>×</button>
        </div>
      )}
    </>
  );
}
