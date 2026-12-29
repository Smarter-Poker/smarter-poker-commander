/**
 * Member Profile
 * /commander/members/[id]
 *
 * Detailed staff 360-degree view of a single member:
 * - Personal info, avatar, membership status, Ban / Responsible Gaming exclusion badge
 * - Time balance, comp balance, total visits
 * - PIN-protected Add Time, Ban / Suspend / Reinstate selector, Editable Staff Notes
 * - Print Member Card modal (safe pop-up check & HTML escaping)
 * - Tabs: Overview, Sessions (member_id filtered), Transactions (Cashier), Comps, Tournaments, Notes
 * NO EMOJIS (per /no-emoji-commander)
 */
import { copyText } from '../../../src/lib/commander/copyText';
import { membershipPlanStatus } from '../../../src/lib/commander/memberDefaults';
import useClubBranding from '../../../src/lib/commander/useClubBranding';
import useVisibilityPolling from '../../../src/hooks/useVisibilityPolling';

import CommanderMetricCard from '../../../src/components/commander/shared/CommanderMetricCard';
import dynamic from 'next/dynamic';
import { useState, useEffect, useCallback, useRef } from 'react';
import { returnToPreviousPage } from '../../../src/lib/commander/returnToPreviousPage';
import { useRouter } from 'next/router';
import SEOHead from '../../../src/components/seo/SEOHead';
import {
  Clock, DollarSign, Users, Calendar, Loader2, Plus, Minus, Ban, Check,
  ShieldAlert, ShieldCheck, Printer, Lock, AlertTriangle, Save, X, ArrowLeft,
  CreditCard, Award, FileText, Eye, EyeOff, ScanLine, QrCode, ExternalLink, RefreshCw, Smartphone,
  ChevronDown, ChevronUp, RotateCcw,
} from 'lucide-react';
import CommanderLayout from '../../../src/components/commander/shared/CommanderLayout';
import { useCommanderSync, broadcastChange } from '../../../src/lib/commander/useCommanderSync';
import { busEmit } from '../../../src/engine/EventBus';
import { getStaffSession } from '../../../src/lib/commander/clientAuth';
import { commanderFetch } from '../../../src/lib/commander/commanderFetch';
import { countVideoInputs, cameraCaptureSupported, chooseIdEntryMode } from '../../../src/lib/commander/memberIdScannerEntry';
import { idImageMemberPatch, saveMemberIdEntry } from '../../../src/lib/commander/memberIdSave';
import { hasRole, CASHIER_VIEW_ROLES, ID_DOCUMENT_VIEW_ROLES, PRINT_QUEUE_ROLES, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import {
  DEFAULT_ID_SECURITY,
  normalizeIdSecurityConfig,
  readIdSecurityFromSettings,
  isIsoDateInPast,
} from '../../../src/lib/commander/idSecurityConfig';
import PageBar from '../../../src/components/commander/shared/PageBar';
import { SatinButton, SatinChip, SatinDialog } from '../../../src/components/commander/shared/Satin';
import InlineStyle from '../../../src/components/commander/shared/InlineStyle';
import LoadError from '../../../src/components/commander/shared/LoadError';
import { useConfirmAction } from '../../../src/components/commander/shared/ConfirmModal';
import { apiData, apiError, apiFailed, asArray, readJson } from '../../../src/lib/commander/apiShape';
import { formatDateKey } from '../../../src/lib/commander/businessDate';
import { displayTxNotes } from '../../../src/components/commander/cashier/cashierUtils';
import { compLogSign } from '../../../src/lib/commander/compRules';
import StaffPinModal from '../../../src/components/commander/shared/StaffPinModal';
import MemberLeagueBadges from '../../../src/components/commander/leagues/MemberLeagueBadges';
import {
  cacheVerifiedStaffPin,
  clearCachedVerifiedStaffPin,
  getCachedVerifiedStaffPin,
} from '../../../src/lib/commander/staffPinCache';

function formatHoursMinutes(minutes) {
  const numeric = Number(minutes);
  if (!Number.isFinite(numeric)) return '0h 0m';
  const rounded = Math.round(numeric);
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return `${sign}${hours}h ${mins}m`;
}

function formatSafeDate(raw) {
  if (!raw) return '--';
  const key = String(raw).trim().slice(0, 10);
  const formatted = formatDateKey(key);
  if (formatted) return formatted;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? '--' : d.toLocaleDateString();
}

function generateOperationUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return '00000000-0000-4000-8000-000000000000'.replace(/[0]/g, () => Math.floor(Math.random() * 16).toString(16));
}

function buildPinOverrideHeaders(verifiedStaff) {
  const headers = { 'Content-Type': 'application/json' };
  if (verifiedStaff && typeof verifiedStaff === 'object' && verifiedStaff.sig) {
    headers['x-staff-override'] = JSON.stringify(verifiedStaff);
  }
  return headers;
}

const MemberLoyaltyPanel = dynamic(() => import('../../../src/components/commander/members/MemberLoyaltyPanel'), { ssr: false });
const MemberArenaFlywheelPanel = dynamic(() => import('../../../src/components/commander/members/MemberArenaFlywheelPanel'), { ssr: false });
const MembershipLifecyclePanel = dynamic(() => import('../../../src/components/commander/members/MembershipLifecyclePanel'), { ssr: false });
const MembershipFormButton = dynamic(() => import('../../../src/components/commander/members/MembershipFormButton'), { ssr: false });
const MemberCard = dynamic(() => import('../../../src/components/commander/members/MemberCard'), { ssr: false });
const LinkedPlayerAccountCard = dynamic(() => import('../../../src/components/commander/members/LinkedPlayerAccountCard'), { ssr: false });
const PlayerAiInsightsCard = dynamic(() => import('../../../src/components/commander/members/PlayerAiInsightsCard'), { ssr: false });
const MemberPlayRewards = dynamic(() => import('../../../src/components/commander/members/VenueRewards').then((m) => m.MemberPlayRewards), { ssr: false });
const LoyaltyWalletPassCard = dynamic(() => import('../../../src/components/commander/members/LoyaltyWalletPassCard'), { ssr: false });
const MemberQuickReprintStrip = dynamic(() => import('../../../src/components/commander/members/MemberQuickReprintStrip'), { ssr: false });
const MemberFreerollHistoryCard = dynamic(
  () => import('../../../src/components/commander/freerolls/MemberFreerollHistoryCard'),
  { ssr: false }
);
const IdCaptureModal = dynamic(
  () => import('@smarter-poker/commander-shared/components/commander/members/IdCaptureModal'),
  { ssr: false },
);
// The plugged-in ID scanner / by-hand window. The camera capture above cannot
// help a desk computer with no camera; this is where its dead ends now lead.
const MemberIdScannerModal = dynamic(
  () => import('../../../src/components/commander/members/MemberIdScannerModal'),
  { ssr: false },
);

// An ID scanned with no window open finds its member, or starts Add Member.
const MemberPageIdScan = dynamic(
  () => import('../../../src/components/commander/members/MemberPageIdScan'),
  { ssr: false },
);
const LawfulErasureModal = dynamic(
  () => import('../../../src/components/commander/modals/LawfulErasureModal'),
  { ssr: false },
);

const ID_VIEW_AUTO_HIDE_SECONDS = 60;

function collapseCanvas(canvas) {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch (_err) {
    // Already detached.
  }
}

function drawIdImageWatermark(ctx, width, height, verifierName, viewedAt = new Date()) {
  if (!ctx || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return '';
  }
  const cleanName = typeof verifierName === 'string' && verifierName.trim()
    ? verifierName.trim()
    : 'Authorized Supervisor';
  const stamp = viewedAt instanceof Date && !Number.isNaN(viewedAt.getTime())
    ? viewedAt.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '';
  const text = stamp ? `Viewed By ${cleanName} \u2022 ${stamp}` : `Viewed By ${cleanName}`;
  const fontSize = Math.max(12, Math.min(28, Math.round(Math.min(width, height) * 0.042)));

  ctx.save();
  ctx.font = `600 ${fontSize}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.translate(width / 2, height / 2);
  ctx.rotate(-Math.PI / 6);
  const stepY = Math.max(Math.round(fontSize * 3.8), Math.round(height * 0.28));
  for (let y = -height; y <= height; y += stepY) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
    ctx.fillText(text, 1, y + 1);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.fillText(text, 0, y);
  }
  ctx.restore();
  return text;
}

const TIER_COLORS = {
  daily: '#1054AE',
  weekly: '#1054AE',
  monthly: '#1054AE',
  yearly: '#1054AE',
  vip: '#1054AE',
  standard: '#BDD0E2',
};

const TIER_LABELS = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  yearly: 'Yearly',
  vip: 'Legacy VIP Access',
  standard: 'No Plan',
};

const STATUS_COLORS = {
  active: '#1054AE',
  suspended: '#1054AE',
  expired: '#9FB3C8',
  banned: '#EF4444',
};

const STATUS_LABELS = {
  active: 'Active',
  suspended: 'Suspended',
  expired: 'Expired',
  banned: 'Banned',
};

const TX_TYPE_LABELS = {
  buy_in: 'Buy-In',
  cash_out: 'Cash-Out',
  add_on: 'Add-On',
  time_purchase: 'Time Purchase',
  membership: 'Membership',
  void: 'Void',
  chip_fill: 'Chip Fill',
  table_credit: 'Table Credit',
};

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'transactions', label: 'Transactions' },
  { id: 'comps', label: 'Comps' },
  { id: 'tournaments', label: 'Tournaments' },
  { id: 'notes', label: 'Notes' },
];

function extractErrText(json, fallback) {
  if (!json) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (json.error && typeof json.error.message === 'string' && json.error.message.trim()) return json.error.message.trim();
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function formatStatus(val) {
  if (!val) return 'Unknown';
  const k = String(val).toLowerCase();
  return STATUS_LABELS[k] || k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatTier(val) {
  if (!val) return 'No Plan';
  const k = String(val).toLowerCase();
  return TIER_LABELS[k] || k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function MemberProfile() {
  useEffect(() => { busEmit.sessionStart('commander-members-id'); }, []);
  const router = useRouter();
  const { id } = router.query;
  const [staffSession, setStaffSession] = useState(null);
  useEffect(() => {
    const refreshSession = () => {
      let session = null;
      try { session = JSON.parse(getStaffSession() || 'null'); } catch { /* Invalid session */ }
      if (!session?.venue_id) {
        setStaffSession(null);
        router.replace('/commander/login').catch(e => console.warn('[MemberProfile] Login redirect:', e.message));
        return;
      }
      setStaffSession(session);
    };
    const onStorage = event => {
      if (!event.key || event.key === 'commander_staff') refreshSession();
    };
    refreshSession();
    window.addEventListener('storage', onStorage);
    window.addEventListener('commander:staff-session-refreshed', refreshSession);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('commander:staff-session-refreshed', refreshSession);
    };
  }, [router]);

  const profileKey = JSON.stringify([staffSession?.venue_id, id, staffSession?.id, staffSession?.user_id, staffSession?.role]);
  return <MemberProfileView key={profileKey} id={id} staffSession={staffSession} />;
}

function MemberProfileView({ id, staffSession }) {
  const { logoUrl: venueReceiptLogo } = useClubBranding();
  const router = useRouter();
  const venueId = staffSession?.venue_id;
  const venueName = staffSession?.venue_name || '';
  const { requestConfirm, ConfirmDialog } = useConfirmAction();

  // Member & related data
  const [member, setMember] = useState(null);
  const [linkedProfile, setLinkedProfile] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [compHistory, setCompHistory] = useState([]);
  const [tournamentResults, setTournamentResults] = useState([]);
  const [tournamentSummary, setTournamentSummary] = useState(null);
  const [rgStatus, setRgStatus] = useState(null);
  const [rgError, setRgError] = useState(false);

  // UI state
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [tab, setTab] = useState('overview');
  const [receipts, setReceipts] = useState([]);
  const [managerThresholdMinutes, setManagerThresholdMinutes] = useState(240);
  const [highlightedReceiptId, setHighlightedReceiptId] = useState(null);
  const [pendingCardOp, setPendingCardOp] = useState(null);
  const [cardReason, setCardReason] = useState('');
  const [reverseReceipt, setReverseReceipt] = useState(null);
  const [timeAdjustMode, setTimeAdjustMode] = useState('add');
  const [showTimeHistory, setShowTimeHistory] = useState(false);
  const [lastReceipt, setLastReceipt] = useState(null);
  const [showLawfulErasure, setShowLawfulErasure] = useState(false);
  const cardTimeHistoryRef = useRef(null);
  const deepLinkScrolledRef = useRef('');
  const [rewardsSyncSeq, setRewardsSyncSeq] = useState(0);
  const [winLossYear, setWinLossYear] = useState(() => new Date().getFullYear());
  const [loadingWinLoss, setLoadingWinLoss] = useState(false);
  const canViewCashierStatements = hasRole(staffSession, CASHIER_VIEW_ROLES);
  const cardAttempt = useRef(null);
  function cardOperationSlot(action, value, reason) {
    return `commander.card_adj.${JSON.stringify([venueId, id, action, value, reason])}`;
  }
  const scanPendingCardOperation = useCallback(() => {
    if (typeof window === 'undefined' || !window.sessionStorage || !id) return null;
    try {
      const prefix = 'commander.card_adj.';
      const dotPrefix = `commander.card_adj.${id}.`;
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const key = window.sessionStorage.key(i);
        if (!key || !key.startsWith(prefix)) continue;
        const storedOpId = window.sessionStorage.getItem(key);
        if (!storedOpId) continue;
        if (key.startsWith(dotPrefix)) {
          const action = key.slice(dotPrefix.length) || 'manual';
          return { slot: key, operationId: storedOpId, action, value: '', reason: '' };
        }
        const suffix = key.slice(prefix.length);
        if (suffix.startsWith('[')) {
          try {
            const parsed = JSON.parse(suffix);
            if (
              Array.isArray(parsed)
              && String(parsed[1]) === String(id)
              && (!venueId || String(parsed[0]) === String(venueId))
            ) {
              return {
                slot: key,
                operationId: storedOpId,
                action: String(parsed[2] || 'manual'),
                value: parsed[3] ?? '',
                reason: String(parsed[4] || ''),
              };
            }
          } catch {
            // Ignore malformed storage entry.
          }
        }
      }
    } catch {
      // Ignore restricted sessionStorage errors.
    }
    return null;
  }, [venueId, id]);
  function cardOperation(action, value, reason) {
    const slot = cardOperationSlot(action, value, reason);
    try {
      if (typeof window !== 'undefined' && window.sessionStorage) {
        const stored = window.sessionStorage.getItem(slot);
        if (stored) {
          setPendingCardOp({ slot, operationId: stored, action, value, reason });
          return { slot, id: stored };
        }
        const fresh = generateOperationUuid();
        window.sessionStorage.setItem(slot, fresh);
        setPendingCardOp({ slot, operationId: fresh, action, value, reason });
        return { slot, id: fresh };
      }
    } catch {
      // Fall back to in-memory ref if sessionStorage is unavailable.
    }
    if (cardAttempt.current?.key !== slot) cardAttempt.current = { key: slot, id: generateOperationUuid() };
    return { slot, id: cardAttempt.current.id };
  }
  function clearCardOperation(slot) {
    if (!slot || cardAttempt.current?.key === slot) cardAttempt.current = null;
    try {
      if (typeof window !== 'undefined' && window.sessionStorage && slot) {
        window.sessionStorage.removeItem(slot);
      }
    } catch {
      // Ignore storage cleanup errors.
    }
    setPendingCardOp(scanPendingCardOperation());
  }
  const [addTimeAmount, setAddTimeAmount] = useState('');
  const [showAddTime, setShowAddTime] = useState(false);
  const [showCardModal, setShowCardModal] = useState(false);
  const [printingCard, setPrintingCard] = useState(false);
  const [verifyScanOpen, setVerifyScanOpen] = useState(false);
  const [verifyScanInput, setVerifyScanInput] = useState('');
  const [verifyScanStatus, setVerifyScanStatus] = useState(null); // null | 'ok' | 'mismatch'
  const [cardPrintPrefs, setCardPrintPrefs] = useState({ format: '80mm', mode: 'auto', theme: 'light', density: 'crisp', copies: 1, autoPrintOnEnroll: true });
  const [includeCr80Photo, setIncludeCr80Photo] = useState(true);
  const [printerConnected, setPrinterConnected] = useState(false);
  const [printerName, setPrinterName] = useState('');
  const [notesEdit, setNotesEdit] = useState(null);
  const notesDraft = notesEdit ?? (member?.notes || '');
  const [historyErrors, setHistoryErrors] = useState({});
  const loadedProfile = useRef(false);
  const mounted = useRef(false);
  const currentRequest = useRef(0);
  const [savingNotes, setSavingNotes] = useState(false);
  const [submittingAction, setSubmittingAction] = useState(false);

  // Private Club ID Images (canvas-only rendering; zero object URLs, zero downloads;
  // Owner/Supervisor PIN-gated view token held strictly in volatile memory)
  const [showIdImages, setShowIdImages] = useState(false);
  const [loadingIdImages, setLoadingIdImages] = useState(false);
  const [uploadingIdImages, setUploadingIdImages] = useState(false);
  const [idImagesError, setIdImagesError] = useState('');
  const [idImageSides, setIdImageSides] = useState({ front: false, back: false, waiver: false });
  const [idImagesReloadKey, setIdImagesReloadKey] = useState(0);
  const [showIdCapture, setShowIdCapture] = useState(false);
  // Plugged-in ID scanner / by-hand window (no camera needed).
  const [showIdScannerEntry, setShowIdScannerEntry] = useState(false);
  const [idEntryNoCamera, setIdEntryNoCamera] = useState(false);
  const [idCameraAvailable, setIdCameraAvailable] = useState(false);
  const [showIdViewPin, setShowIdViewPin] = useState(false);
  const [idViewPin, setIdViewPin] = useState('');
  const [idViewPinError, setIdViewPinError] = useState('');
  const [idViewPinLoading, setIdViewPinLoading] = useState(false);
  const [idViewSecondsLeft, setIdViewSecondsLeft] = useState(0);
  // The club's own age rule, from Settings. Null until read: never guess it.
  const [minimumAge, setMinimumAge] = useState(null);
  const [requireFrontAndBack, setRequireFrontAndBack] = useState(DEFAULT_ID_SECURITY.require_front_and_back !== false);
  const frontIdCanvasRef = useRef(null);
  const backIdCanvasRef = useRef(null);
  const waiverIdCanvasRef = useRef(null);
  const idViewTokenRef = useRef(null);
  const idViewVerifierRef = useRef('');
  const idViewTtlRef = useRef(ID_VIEW_AUTO_HIDE_SECONDS);
  const idViewPinInputRef = useRef(null);

  const collapseIdImageCanvases = useCallback(() => {
    collapseCanvas(frontIdCanvasRef.current);
    collapseCanvas(backIdCanvasRef.current);
    collapseCanvas(waiverIdCanvasRef.current);
    setIdImageSides({ front: false, back: false, waiver: false });
  }, []);

  const clearIdImageViewer = useCallback(() => {
    idViewTokenRef.current = null;
    idViewVerifierRef.current = '';
    idViewTtlRef.current = ID_VIEW_AUTO_HIDE_SECONDS;
    setShowIdImages(false);
    setShowIdViewPin(false);
    setIdViewPin('');
    setIdViewPinError('');
    setIdViewPinLoading(false);
    setIdViewSecondsLeft(0);
    collapseIdImageCanvases();
  }, [collapseIdImageCanvases]);

  // Collapse private ID image canvases & wipe volatile token on unmount.
  useEffect(() => {
    return () => {
      idViewTokenRef.current = null;
      idViewVerifierRef.current = '';
      collapseCanvas(frontIdCanvasRef.current);
      collapseCanvas(backIdCanvasRef.current);
      collapseCanvas(waiverIdCanvasRef.current);
    };
  }, []);

  // Reset ID image view whenever navigating to another member.
  useEffect(() => {
    clearIdImageViewer();
    setShowIdCapture(false);
    setShowIdScannerEntry(false);
    setIdImagesError('');
  }, [id, clearIdImageViewer]);

  // PIN modal state
  const [pinModal, setPinModal] = useState(null); // { title, subtitle, action, requiredRoles, roleErrorMessage }

  // Hydrate any unconfirmed pending card-time operation key from sessionStorage
  useEffect(() => {
    setPendingCardOp(scanPendingCardOperation());
  }, [scanPendingCardOperation]);

  // One-tap deep-link from Reports (?expand=card-time&receipt=<id>)
  useEffect(() => {
    if (!router.isReady || loading) return undefined;
    const expandRaw = Array.isArray(router.query.expand) ? router.query.expand[0] : router.query.expand;
    const receiptRaw = Array.isArray(router.query.receipt) ? router.query.receipt[0] : router.query.receipt;
    const expandVal = String(expandRaw || '').trim().toLowerCase();
    const receiptVal = String(receiptRaw || '').trim();
    if (expandVal !== 'card-time') return undefined;

    setShowTimeHistory(true);
    if (receiptVal) {
      setHighlightedReceiptId(receiptVal);
    }

    const scrollKey = `${id}:${expandVal}:${receiptVal}:${receipts.length}`;
    if (deepLinkScrolledRef.current === scrollKey) return undefined;
    deepLinkScrolledRef.current = scrollKey;

    const timer = setTimeout(() => {
      if (typeof document === 'undefined') return;
      let targetEl = null;
      if (receiptVal && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(receiptVal)) {
        try {
          targetEl = document.querySelector(`[data-card-time-receipt-id="${receiptVal}"]`);
        } catch {
          targetEl = null;
        }
      }
      if (!targetEl) targetEl = cardTimeHistoryRef.current;
      if (targetEl && typeof targetEl.scrollIntoView === 'function') {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [router.isReady, router.query.expand, router.query.receipt, loading, id, receipts.length]);

  // Toast
  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.receipt ? 7000 : 4000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const fetchMember = useCallback(async (signalOrOpts, extraOpts) => {
    if (!mounted.current || !id || !venueId) return;
    const isSignal = signalOrOpts instanceof AbortSignal;
    const signal = isSignal
      ? signalOrOpts
      : (signalOrOpts?.signal instanceof AbortSignal ? signalOrOpts.signal : undefined);
    const wantSilent = isSignal ? Boolean(extraOpts?.silent) : Boolean(signalOrOpts?.silent);
    const silent = Boolean(wantSilent && loadedProfile.current);
    const fetchOpts = signal ? { signal } : {};
    const request = ++currentRequest.current;
    const current = () => mounted.current && request === currentRequest.current && !signal?.aborted;
    if (!silent) {
      if (!loadedProfile.current) setLoading(true);
      setLoadError(null);
    }
    const readSection = async url => {
      try {
        const res = await commanderFetch(url, fetchOpts);
        const json = await readJson(res);
        return { res, json };
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        return { res: null, json: null };
      }
    };
    try {
      const [profile, sessionFeed, tournamentFeed, compFeed, cashierFeed] = await Promise.all([
        readSection(`/api/commander/members/${id}?venue_id=${venueId}&card_time_receipts=1`),
        readSection(`/api/commander/time-billing/sessions?venue_id=${venueId}&member_id=${id}`),
        readSection(`/api/commander/tournaments/player-results?member_id=${id}&venue_id=${venueId}`),
        readSection(`/api/commander/comps/balances?venue_id=${venueId}&history=true&member_id=${id}`),
        hasRole(staffSession, CASHIER_VIEW_ROLES)
          ? readSection(`/api/commander/cashier?venue_id=${venueId}&member_id=${id}&limit=50`)
          : null,
      ]);
      if (!current()) return;
      if (profile.res?.status === 404) {
        if (!silent) setMember(null);
        return;
      }
      const loadedMember = apiData(profile.json).member;
      if (apiFailed(profile.res, profile.json) || !loadedMember || String(loadedMember.id) !== String(id)) {
        if (!silent) setLoadError(apiError(profile.res, profile.json, 'Member Profile'));
        return;
      }
      loadedProfile.current = true;
      setMember(loadedMember);
      setLinkedProfile(apiData(profile.json).linked_profile || null);
      setReceipts(asArray(apiData(profile.json).receipts));
      const serverThreshold = Number(apiData(profile.json).manager_threshold_minutes);
      if (Number.isInteger(serverThreshold) && serverThreshold >= 15 && serverThreshold <= 14400) {
        setManagerThresholdMinutes(serverThreshold);
      }
      if (apiData(profile.json).id_security) {
        const normalizedPolicy = normalizeIdSecurityConfig(apiData(profile.json).id_security);
        setRequireFrontAndBack(normalizedPolicy.require_front_and_back !== false);
        setMinimumAge(normalizedPolicy.minimum_age);
      }

      const errors = {};
      const rows = (feed, tabId, field, label) => {
        const data = feed.json?.data;
        const list = Array.isArray(data) ? data : data?.[field];
        if (apiFailed(feed.res, feed.json) || !Array.isArray(list)) {
          errors[tabId] = apiError(feed.res, feed.json, label);
          return [];
        }
        return list;
      };
      setSessions(rows(sessionFeed, 'sessions', 'sessions', 'Session History'));
      setTournamentResults(rows(tournamentFeed, 'tournaments', 'results', 'Tournament History'));
      setTournamentSummary(errors.tournaments ? null : apiData(tournamentFeed.json).summary || null);
      setCompHistory(rows(compFeed, 'comps', 'transactions', 'Comp History')
        .filter(tx => String(tx.member_id) === String(id)));
      setTransactions(cashierFeed ? rows(cashierFeed, 'transactions', 'transactions', 'Cashier Transactions') : []);
      setHistoryErrors(errors);

      const playerId = loadedMember.user_id || loadedMember.id;
      const rg = await readSection(`/api/commander/responsible-gaming/check/${encodeURIComponent(playerId)}?venue_id=${venueId}`);
      if (!current()) return;
      const failed = apiFailed(rg.res, rg.json) || rg.json?.success !== true;
      setRgStatus(failed ? null : apiData(rg.json));
      setRgError(failed);
    } catch (err) {
      if (current() && err?.name !== 'AbortError') {
        console.warn('[MemberProfile] fetch error:', err);
        if (!silent) setLoadError('Could Not Load Member Profile');
      }
    } finally {
      if (current()) setLoading(false);
    }
  }, [id, venueId, staffSession]);

  // Clear prior member's profile state immediately when navigating to another member (e.g. consecutive QR scans)
  useEffect(() => {
    if (!id) return;
    loadedProfile.current = false;
    setMember(null);
    setLinkedProfile(null);
    setSessions([]);
    setTransactions([]);
    setCompHistory([]);
    setTournamentResults([]);
    setTournamentSummary(null);
    setRgStatus(null);
    setRgError(false);
    setReceipts([]);
    setHighlightedReceiptId(null);
    deepLinkScrolledRef.current = '';
    setLastReceipt(null);
    setReverseReceipt(null);
    setShowTimeHistory(false);
    setTimeAdjustMode('add');
    setCardReason('');
    setAddTimeAmount('');
    setNotesEdit(null);
    setHistoryErrors({});
    setShowCardModal(false);
    setShowAddTime(false);
    setShowIdImages(false);
    setShowIdCapture(false);
    setShowIdScannerEntry(false);
    setLoadError(null);
  }, [id]);

  useEffect(() => {
    if (!router.isReady || !id || !venueId) return;
    const _c = new AbortController();
    fetchMember(_c.signal);
    return () => { currentRequest.current++; _c.abort(); };
  }, [router.isReady, id, venueId, fetchMember]);

  useCommanderSync(venueId, () => fetchMember({ silent: true }), { entities: ['members'] });
  useVisibilityPolling(
    () => { void fetchMember(undefined, { silent: true }); },
    30000,
    { enabled: Boolean(router.isReady && id && venueId) },
  );

  const canViewClubIdImages = hasRole(staffSession, ID_DOCUMENT_VIEW_ROLES);
  const canCaptureClubIdImages = hasRole(staffSession, CASHIER_VIEW_ROLES);
  const canQueuePrintStation = hasRole(staffSession, PRINT_QUEUE_ROLES);
  const activeMemberId = member?.id || null;
  const activeMemberIdRef = useRef(activeMemberId);
  activeMemberIdRef.current = activeMemberId;
  const activeFrontIdPath = member?.id_front_storage_path || null;
  const activeBackIdPath = member?.id_back_storage_path || null;
  const activeWaiverPath = member?.waiver_signature_storage_path || null;
  const activeHasFrontId = Boolean(activeFrontIdPath || member?.has_id_front);
  const activeHasBackId = Boolean(activeBackIdPath || member?.has_id_back);
  const activeHasWaiver = Boolean(activeWaiverPath || member?.has_waiver_signature);
  const activeIdCapturedAt = member?.id_images_captured_at || null;
  const viewerDisplayName = staffSession?.display_name || staffSession?.name || 'Authorized Supervisor';

  // Immediately clear open ID viewer if permissions drop or user leaves overview tab.
  useEffect(() => {
    if ((!canViewClubIdImages || tab !== 'overview') && (showIdImages || showIdViewPin || idViewTokenRef.current)) {
      clearIdImageViewer();
    }
  }, [canViewClubIdImages, tab, showIdImages, showIdViewPin, clearIdImageViewer]);

  // 60-second auto-hide countdown + instant tab-switch / window-blur canvas wipe.
  // Computes remaining seconds from wall-clock deadline outside React state updaters (M5).
  useEffect(() => {
    if (!showIdImages) return undefined;
    const initialSeconds = idViewTtlRef.current || ID_VIEW_AUTO_HIDE_SECONDS;
    const deadlineMs = Date.now() + initialSeconds * 1000;
    setIdViewSecondsLeft(initialSeconds);

    const interval = setInterval(() => {
      const remaining = Math.ceil((deadlineMs - Date.now()) / 1000);
      if (remaining <= 0) {
        clearInterval(interval);
        clearIdImageViewer();
        return;
      }
      setIdViewSecondsLeft(remaining);
    }, 1000);

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        clearIdImageViewer();
      }
    };
    const handleWindowBlur = () => {
      clearIdImageViewer();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', handleWindowBlur);
    }

    return () => {
      clearInterval(interval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', handleWindowBlur);
      }
    };
  }, [showIdImages, clearIdImageViewer]);

  const handleAuthorizeIdView = useCallback(async () => {
    const targetMemberId = activeMemberId;
    if (!canViewClubIdImages || !targetMemberId || idViewPinLoading) return;
    if (!idViewPin || idViewPin.length < 4) {
      setIdViewPinError('Enter Owner / Supervisor PIN');
      return;
    }
    setIdViewPinLoading(true);
    setIdViewPinError('');
    setIdImagesError('');
    try {
      const res = await commanderFetch(
        `/api/commander/members/${encodeURIComponent(targetMemberId)}/id-images`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'authorize_view', pin: idViewPin }),
        },
      );
      const authJson = await readJson(res);
      if (!mounted.current || activeMemberIdRef.current !== targetMemberId) return;
      if (!res.ok || !authJson?.success) {
        if (res.status < 500 && res.status !== 429) setIdViewPin('');
        setIdViewPinError(extractErrText(authJson, 'Owner Or Supervisor PIN Required To View ID Images.'));
        return;
      }
      const d = apiData(authJson);
      const token = typeof d.view_token === 'string' && d.view_token.trim() ? d.view_token.trim() : '';
      if (!token) {
        setIdViewPin('');
        setIdViewPinError('Owner Or Supervisor PIN Required To View ID Images.');
        return;
      }
      const verifier = (typeof d.verifier_name === 'string' && d.verifier_name.trim())
        ? d.verifier_name.trim()
        : viewerDisplayName;
      const rawTtl = Number(d.expires_in_seconds);
      const ttl = Number.isFinite(rawTtl) && rawTtl >= 5
        ? Math.min(ID_VIEW_AUTO_HIDE_SECONDS, Math.round(rawTtl))
        : ID_VIEW_AUTO_HIDE_SECONDS;

      idViewTokenRef.current = token;
      idViewVerifierRef.current = verifier;
      idViewTtlRef.current = ttl;
      setIdViewPin('');
      setIdViewPinError('');
      setShowIdViewPin(false);
      setIdViewSecondsLeft(ttl);
      setShowIdImages(true);
    } catch (err) {
      if (mounted.current && activeMemberIdRef.current === targetMemberId) {
        setIdViewPinError(err?.message || 'Server Error Checking PIN. Try Again.');
      }
    } finally {
      if (mounted.current) setIdViewPinLoading(false);
    }
  }, [canViewClubIdImages, activeMemberId, idViewPinLoading, idViewPin, viewerDisplayName]);

  // "Scan / Update ID" opens the camera capture only when this computer can
  // actually run it. With no camera (a desk Mac with a USB ID scanner) the
  // camera capture can only say "No Camera Found", so the plugged-in scanner /
  // by-hand window opens instead.
  const ensureIdScanDecoders = useCallback(async () => {
    await Promise.all([
      import('../../../src/lib/idscan/registerPdf417Fallback'),
      import('../../../src/lib/idscan/registerFaceReader'),
    ]);
  }, []);

  const handleReleaseFaceReader = useCallback(async () => {
    try {
      const mod = await import('../../../src/lib/idscan/registerFaceReader');
      if (typeof mod.releaseFaceReader === 'function') {
        await mod.releaseFaceReader();
      }
    } catch { /* ignore on-demand face reader release error */ }
  }, []);

  useEffect(() => {
    if (showIdCapture || showIdScannerEntry) {
      void ensureIdScanDecoders().catch(() => { /* fallback handled by scanner modal */ });
    }
  }, [showIdCapture, showIdScannerEntry, ensureIdScanDecoders]);

  const openIdScannerEntry = useCallback(({ noCamera = false, cameraAvailable = false } = {}) => {
    void ensureIdScanDecoders().catch(() => { /* fallback handled by scanner modal */ });
    setShowIdCapture(false);
    setIdEntryNoCamera(Boolean(noCamera));
    setIdCameraAvailable(Boolean(cameraAvailable));
    setShowIdScannerEntry(true);
  }, [ensureIdScanDecoders]);

  const openIdEntry = useCallback(async () => {
    await ensureIdScanDecoders().catch(() => { /* fallback handled by scanner modal */ });
    const count = await countVideoInputs();
    if (!mounted.current) return;
    if (chooseIdEntryMode(count, { captureSupported: cameraCaptureSupported() }) === 'scanner') {
      openIdScannerEntry({ noCamera: true, cameraAvailable: false });
      return;
    }
    setShowIdScannerEntry(false);
    setShowIdCapture(true);
  }, [ensureIdScanDecoders, openIdScannerEntry]);

  // The camera capture's "Enter By Hand" (and its close button) only close it.
  // If it closed because there is no camera, staff land on the scanner /
  // by-hand window instead of on nothing.
  const handleIdCaptureClosed = useCallback(async () => {
    setShowIdCapture(false);
    const count = await countVideoInputs();
    if (!mounted.current) return;
    if (count === 0) openIdScannerEntry({ noCamera: true, cameraAvailable: false });
  }, [openIdScannerEntry]);

  const handleCheckIdCamera = useCallback(async () => {
    const count = await countVideoInputs();
    if (mounted.current) setIdCameraAvailable(typeof count === 'number' && count > 0 && cameraCaptureSupported());
    return count;
  }, []);

  // A camera plugged in while the scanner window is open is noticed by itself.
  useEffect(() => {
    if (!showIdScannerEntry) return undefined;
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    if (!md || typeof md.addEventListener !== 'function') return undefined;
    const onChange = () => { handleCheckIdCamera(); };
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [showIdScannerEntry, handleCheckIdCamera]);

  // Save an ID read by the plugged-in scanner or typed by hand, with any
  // pictures the flatbed took. Answers { ok, error } so the window can show
  // exactly why a save was refused.
  const memberHasPhoto = Boolean(member?.photo_url);
  const handleSaveIdDetails = useCallback(async (patch, { idImages, portraitPhotoUrl } = {}) => {
    const targetMemberId = member?.id;
    if (!targetMemberId) return { ok: false, error: 'This Member Is Still Loading. Try Again In A Moment.' };
    const outcome = await saveMemberIdEntry(targetMemberId, patch, {
      idImages,
      photoUrl: memberHasPhoto ? null : portraitPhotoUrl,
    });
    if (!mounted.current || activeMemberIdRef.current !== targetMemberId) return outcome;
    if (Object.keys(outcome.memberPatch).length > 0) {
      setMember((prev) => (prev ? { ...prev, ...outcome.memberPatch } : prev));
      broadcastChange('members');
    }
    if (outcome.imagesSaved) setIdImagesReloadKey((k) => k + 1);
    if (outcome.ok) {
      setIdImagesError('');
      setShowIdScannerEntry(false);
      setToast({
        type: 'success',
        text: outcome.imagesSaved ? 'ID And Pictures Saved To Club Database' : 'ID Details Saved To Club Database',
      });
    }
    return outcome;
  }, [member?.id, memberHasPhoto]);

  const handleRequestIdCapture = useCallback(() => {
    if (!canCaptureClubIdImages) return;
    setShowIdViewPin(false);
    setIdViewPin('');
    setIdViewPinError('');
    setIdImagesError('');
    if (activeHasFrontId || activeHasBackId || activeIdCapturedAt) {
      requestConfirm(
        'Replace Existing Stored ID Images?',
        () => {
          openIdEntry();
        },
        {
          confirmLabel: 'Confirm Replace',
          cancelLabel: 'Cancel',
          variant: 'warning',
        },
      );
      return;
    }
    openIdEntry();
  }, [canCaptureClubIdImages, activeHasFrontId, activeHasBackId, activeIdCapturedAt, requestConfirm, openIdEntry]);

  // Fetch and render private Club ID Images onto ephemeral watermarked canvases via createImageBitmap
  // (zero object URLs, zero download links) and collapse canvases on hide/unmount/tab change.
  useEffect(() => {
    const viewToken = idViewTokenRef.current;
    if (!showIdImages || !canViewClubIdImages || tab !== 'overview' || !activeMemberId || !viewToken) {
      collapseIdImageCanvases();
      setLoadingIdImages(false);
      return undefined;
    }

    const frontCanvas = frontIdCanvasRef.current;
    const backCanvas = backIdCanvasRef.current;
    const waiverCanvas = waiverIdCanvasRef.current;
    const controller = new AbortController();
    const activeVerifier = idViewVerifierRef.current || viewerDisplayName;
    let active = true;
    setLoadingIdImages(true);
    setIdImagesError('');
    collapseCanvas(frontCanvas);
    collapseCanvas(backCanvas);
    collapseCanvas(waiverCanvas);

    const sidesToFetch = [];
    if (activeHasFrontId || (!activeHasBackId && !activeHasWaiver && activeIdCapturedAt)) sidesToFetch.push('front');
    if (activeHasBackId || (!activeHasFrontId && !activeHasWaiver && activeIdCapturedAt)) sidesToFetch.push('back');
    if (activeHasWaiver) sidesToFetch.push('waiver');
    if (sidesToFetch.length === 0) sidesToFetch.push('front', 'back');

    const paintSide = async (side) => {
      const res = await commanderFetch(
        `/api/commander/members/${encodeURIComponent(activeMemberId)}/id-images?side=${side}`,
        {
          signal: controller.signal,
          headers: { 'X-Id-View-Token': viewToken },
        },
      );
      if (res.status === 404) return { ok: false, missing: true };
      if (!res.ok) {
        const errJson = await readJson(res);
        return {
          ok: false,
          unauthorized: res.status === 401 || res.status === 403,
          error: extractErrText(errJson, `Failed To Load Club ID Images (${res.status})`),
        };
      }
      const blob = await res.blob();
      if (!active) return { ok: false };
      if (typeof createImageBitmap !== 'function') {
        return { ok: false, error: 'This Browser Cannot Render Private ID Images.' };
      }
      const bitmap = await createImageBitmap(blob);
      try {
        if (!active) return { ok: false };
        const canvas = side === 'front'
          ? frontIdCanvasRef.current
          : side === 'back'
            ? backIdCanvasRef.current
            : waiverIdCanvasRef.current;
        if (!canvas) return { ok: false };
        const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
          ? Math.min(2, Math.max(1, window.devicePixelRatio))
          : 1;
        const scaleFactor = Math.min(bitmap.width, bitmap.height) < 600 ? dpr : 1;
        canvas.width = Math.max(1, Math.round(bitmap.width * scaleFactor));
        canvas.height = Math.max(1, Math.round(bitmap.height * scaleFactor));
        const ctx = canvas.getContext('2d');
        if (!ctx) return { ok: false };
        if (side === 'waiver') {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        if (scaleFactor !== 1) {
          ctx.save();
          ctx.scale(scaleFactor, scaleFactor);
          ctx.drawImage(bitmap, 0, 0);
          ctx.restore();
        } else {
          ctx.drawImage(bitmap, 0, 0);
        }
        drawIdImageWatermark(ctx, canvas.width, canvas.height, activeVerifier);
        return { ok: true };
      } finally {
        if (typeof bitmap.close === 'function') bitmap.close();
      }
    };

    Promise.all(sidesToFetch.map(async (side) => [side, await paintSide(side)]))
      .then((entries) => {
        if (!active) return;
        const loaded = { front: false, back: false, waiver: false };
        let firstError = '';
        let unauthorized = false;
        for (const [side, outcome] of entries) {
          if (outcome.ok) loaded[side] = true;
          else {
            if (outcome.unauthorized) unauthorized = true;
            if (outcome.error && !firstError) firstError = outcome.error;
          }
        }
        if (unauthorized && !loaded.front && !loaded.back && !loaded.waiver) {
          clearIdImageViewer();
          setIdImagesError(firstError || 'Owner Or Supervisor PIN Required To View ID Images.');
          return;
        }
        setIdImageSides(loaded);
        if (firstError) {
          setIdImagesError(firstError);
        } else if (!loaded.front && !loaded.back && !loaded.waiver) {
          setIdImagesError('No Club ID Images Found On File.');
        }
      })
      .catch((err) => {
        if (!active || err?.name === 'AbortError') return;
        setIdImagesError(err?.message || 'Failed To Load Club ID Images.');
      })
      .finally(() => {
        if (active) setLoadingIdImages(false);
      });

    return () => {
      active = false;
      controller.abort();
      collapseCanvas(frontCanvas);
      collapseCanvas(backCanvas);
      collapseCanvas(waiverCanvas);
      collapseCanvas(frontIdCanvasRef.current);
      collapseCanvas(backIdCanvasRef.current);
      collapseCanvas(waiverIdCanvasRef.current);
    };
  }, [
    showIdImages,
    canViewClubIdImages,
    tab,
    activeMemberId,
    activeFrontIdPath,
    activeBackIdPath,
    activeWaiverPath,
    activeHasFrontId,
    activeHasBackId,
    activeHasWaiver,
    activeIdCapturedAt,
    idImagesReloadKey,
    viewerDisplayName,
    collapseIdImageCanvases,
    clearIdImageViewer,
  ]);

  const handleIdCaptureComplete = useCallback(async ({ fields = null, idImages = null, portraitPhotoUrl = null } = {}) => {
    const targetMemberId = member?.id;
    if (!targetMemberId) return;
    if (!idImages || (!idImages.front && !idImages.back)) {
      setIdImagesError('No ID Images Were Captured. Please Try Again.');
      return;
    }

    const cleanText = (val) => (typeof val === 'string' && val.trim() ? val.trim() : '');
    const cleanDate = (val) => {
      const s = cleanText(val).slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
    };

    const decodedFields = fields && typeof fields === 'object' ? fields : {};
    const metadataPatch = {};

    const nextExpiry = cleanDate(decodedFields.id_expiry);
    const currentExpiry = cleanDate(member.id_expiry);
    if (
      nextExpiry
      && !isIsoDateInPast(nextExpiry)
      && (!currentExpiry || isIsoDateInPast(currentExpiry) || nextExpiry > currentExpiry)
    ) {
      metadataPatch.id_expiry = nextExpiry;
    }
    if (!cleanText(member.id_state)) {
      const nextState = cleanText(decodedFields.id_state);
      if (nextState) metadataPatch.id_state = nextState;
    }
    if (!cleanText(member.id_type)) {
      const nextType = cleanText(decodedFields.id_type);
      if (nextType) metadataPatch.id_type = nextType;
    }
    if (!cleanDate(member.date_of_birth)) {
      const nextDob = cleanDate(decodedFields.date_of_birth);
      if (nextDob) metadataPatch.date_of_birth = nextDob;
    }
    if (!cleanText(member.photo_url) && typeof portraitPhotoUrl === 'string' && portraitPhotoUrl.trim()) {
      metadataPatch.photo_url = portraitPhotoUrl.trim();
    }
    const hasMaskedField = member.id_number_masked !== undefined;
    const isIdNumberMissing = hasMaskedField
      ? (!cleanText(member.id_number) && !cleanText(member.id_number_masked))
      : (!cleanText(member.id_number) && !member.has_id_on_file);
    if (isIdNumberMissing) {
      const nextIdNumber = cleanText(decodedFields.id_number);
      if (nextIdNumber) metadataPatch.id_number = nextIdNumber;
    }
    const hasMetadataPatch = Object.keys(metadataPatch).length > 0;

    setUploadingIdImages(true);
    setIdImagesError('');
    try {
      const res = await commanderFetch(
        `/api/commander/members/${encodeURIComponent(targetMemberId)}/id-images`,
        {
          method: 'POST',
          body: JSON.stringify(idImages),
        },
      );
      const json = await readJson(res);
      if (!mounted.current || activeMemberIdRef.current !== targetMemberId) return;
      if (!res.ok || !json?.success) {
        setIdImagesError(extractErrText(json, `Failed To Save Club ID Images (${res.status})`));
        return;
      }
      const payload = apiData(json);
      const metaSource = payload.member && typeof payload.member === 'object' ? payload.member : payload;
      const imageMetaPatch = idImageMemberPatch(metaSource);

      let updatedDetailsPatch = {};
      let detailsWarning = '';
      if (hasMetadataPatch) {
        try {
          const putRes = await commanderFetch(`/api/commander/members/${encodeURIComponent(targetMemberId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(metadataPatch),
          });
          const putJson = await readJson(putRes);
          if (!mounted.current || activeMemberIdRef.current !== targetMemberId) return;
          if (putRes.ok && putJson?.success) {
            const putMember = apiData(putJson).member;
            updatedDetailsPatch = putMember && typeof putMember === 'object'
              ? putMember
              : metadataPatch;
          } else {
            detailsWarning = extractErrText(putJson, `Update Failed (${putRes.status})`);
          }
        } catch (putErr) {
          detailsWarning = putErr?.message || 'Network Error';
        }
      }

      if (!mounted.current || activeMemberIdRef.current !== targetMemberId) return;
      setMember((prev) => (prev ? { ...prev, ...updatedDetailsPatch, ...imageMetaPatch } : prev));
      if (detailsWarning) {
        const warnMsg = `Club ID Images Saved, But Missing Details Could Not Be Updated (${detailsWarning})`;
        setIdImagesError(warnMsg);
        setToast({ type: 'error', text: warnMsg });
      } else {
        setToast({
          type: 'success',
          text: hasMetadataPatch ? 'ID Images & Details Saved To Club Database' : 'ID Images Saved To Club Database',
        });
      }
      if (showIdImages) {
        setIdImagesReloadKey((k) => k + 1);
      }
      broadcastChange('members');
    } catch (err) {
      if (mounted.current && activeMemberIdRef.current === targetMemberId) {
        setIdImagesError(err?.message || 'Failed To Save Club ID Images.');
      }
    } finally {
      if (mounted.current) setUploadingIdImages(false);
    }
  }, [member, showIdImages]);

  // Open unified StaffPinModal for protected mutations (reuses 5-minute role-matched PIN cache
  // only when the terminal's own signed-in session already holds the required role, preventing
  // walk-away privilege escalation after a one-time manager override on a cashier terminal).
  const openPinPrompt = (title, subtitle, action, { requiredRoles = CASHIER_VIEW_ROLES } = {}) => {
    if (submittingAction) return;
    const roles = requiredRoles || CASHIER_VIEW_ROLES;
    const managerOnly = roles === MANAGER_ROLES
      || (Array.isArray(roles) && roles.length > 0 && roles.every((r) => MANAGER_ROLES.includes(r)));
    const roleErrorMessage = managerOnly
      ? 'Manager PIN Required For This Action'
      : 'Insufficient Role Permissions';
    const allowCache = hasRole(staffSession, roles);

    const cachedStaff = allowCache ? getCachedVerifiedStaffPin(venueId, roles) : null;
    if (cachedStaff) {
      setSubmittingAction(true);
      Promise.resolve()
        .then(() => action(cachedStaff))
        .catch((err) => {
          const status = Number(err?.status || 0);
          const msg = String(err?.message || '');
          if (status === 401 || status === 403 || /override|expired|unauthorized|forbidden/i.test(msg)) {
            clearCachedVerifiedStaffPin(venueId);
          }
          setToast({ type: 'error', text: msg || 'Action Failed. Please Try Again.' });
        })
        .finally(() => {
          setSubmittingAction(false);
        });
      return;
    }

    setPinModal({ title, subtitle, action, requiredRoles: roles, roleErrorMessage, allowCache });
  };

  const handlePrintTimeSlip = async (receipt) => {
    if (!receipt || !member) return;
    try {
      const [{ printCardTimeSlip }] = await Promise.all([
        import('../../../src/lib/commander/cardTimeSlip'),
        import('../../../src/lib/commander/receiptTemplates'),
      ]);
      const res = await printCardTimeSlip(receipt, member, venueName || 'Club Commander', venueReceiptLogo);
      if (res?.printed) {
        setToast({ type: 'success', text: 'Card Time Slip Sent To Printer' });
      } else {
        setToast({ type: 'error', text: 'Could Not Print Card Time Slip' });
      }
    } catch {
      setToast({ type: 'error', text: 'Could Not Print Card Time Slip' });
    }
  };

  const triggerWalletPassSyncIfRelevant = (targetMember) => {
    if (!id || !targetMember) return;
    if (!Boolean(targetMember.user_id)) return;
    commanderFetch('/api/commander/members/loyalty-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ member_id: id, action: 'sync' }),
    })
      .then((res) => {
        if (!res?.ok) {
          console.warn('[MemberProfile] background loyalty sync warning:', res?.status);
        }
      })
      .catch(() => {});
  };

  // PIN-protected Add Time / High-Value & Deduct Manager-Gated Adjustment (atomic delta; reason is optional)
  const requestTimeAdjustment = (retryOverride = null) => {
    const isRetryOverride = Boolean(retryOverride && typeof retryOverride === 'object' && !retryOverride.nativeEvent);
    const effectiveMode = isRetryOverride && retryOverride.mode ? retryOverride.mode : timeAdjustMode;
    const isDeduct = effectiveMode === 'deduct';
    const minutes = isRetryOverride && retryOverride.minutes !== undefined
      ? Number(retryOverride.minutes)
      : Number(addTimeAmount);
    if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 100000) {
      setToast({ type: 'error', text: 'Enter A Valid Number Of Minutes' });
      return;
    }
    const currentBalance = Number(member?.time_balance_minutes || 0);
    if (isDeduct && minutes > currentBalance) {
      setToast({ type: 'error', text: 'Deduction Exceeds Current Time Balance' });
      return;
    }
    const reason = isRetryOverride && typeof retryOverride.reason === 'string'
      ? retryOverride.reason.trim()
      : cardReason.trim();
    const cardAction = isDeduct ? 'manual_deduct' : 'manual';
    const delta = isDeduct ? -minutes : minutes;
    const isHighValueAdd = !isDeduct && minutes >= managerThresholdMinutes;
    const { slot, id: operation } = isRetryOverride && retryOverride.slot && retryOverride.operationId
      ? { slot: retryOverride.slot, id: retryOverride.operationId }
      : cardOperation(cardAction, minutes, reason);
    openPinPrompt(
      isDeduct ? 'Manager PIN Required' : isHighValueAdd ? 'Verify Manager PIN' : 'Verify Staff PIN',
      isDeduct
        ? `Deduct ${minutes} Minutes From ${member.first_name} ${member.last_name}, Card #${member.member_number || member.id}?`
        : `Add ${minutes} Minutes To ${member.first_name} ${member.last_name}, Card #${member.member_number || member.id}?`,
      async (verifiedStaff) => {
        const res = await commanderFetch(`/api/commander/members/${id}`, {
          method: 'PUT',
          headers: buildPinOverrideHeaders(verifiedStaff),
          body: JSON.stringify({
            time_balance_delta: delta,
            card_action: cardAction,
            ...(reason ? { card_reason: reason } : {}),
            card_operation_id: operation,
            override_staff_session: verifiedStaff?.sig ? verifiedStaff : undefined,
          }),
        });
        const json = await readJson(res);
        if (!res.ok || !json?.success) {
          if (res.status === 400 || res.status === 403) {
            clearCardOperation(slot);
          }
          const err = new Error(extractErrText(json, isDeduct ? 'Failed To Deduct Time' : 'Failed To Add Time'));
          err.status = res.status;
          throw err;
        }
        const payload = apiData(json);
        const updatedMember = payload.member || null;
        const returnedReceipt = payload.receipt || null;
        const wasReplayed = Boolean(payload.replayed);

        clearCardOperation(slot);
        if (updatedMember) {
          setMember((prev) => (prev ? { ...prev, ...updatedMember } : updatedMember));
        }
        if (returnedReceipt) {
          setReceipts((prev) => [returnedReceipt, ...prev.filter((r) => r.id !== returnedReceipt.id)]);
          setLastReceipt(returnedReceipt);
        }
        setCardReason('');
        setShowAddTime(false);
        setAddTimeAmount('');

        const beforeMins = typeof returnedReceipt?.before_minutes === 'number'
          ? returnedReceipt.before_minutes
          : currentBalance;
        const afterMins = typeof returnedReceipt?.after_minutes === 'number'
          ? returnedReceipt.after_minutes
          : (typeof updatedMember?.time_balance_minutes === 'number'
            ? updatedMember.time_balance_minutes
            : currentBalance + delta);
        const toastText = wasReplayed
          ? 'Adjustment Already Applied - Balance Confirmed'
          : `${isDeduct ? 'Deducted' : 'Added'} ${minutes} Minutes (${formatHoursMinutes(beforeMins)} -> ${formatHoursMinutes(afterMins)})`;
        setToast({ type: 'success', text: toastText, receipt: returnedReceipt || null });

        broadcastChange('members');
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('commander:member-balance-updated', {
            detail: {
              memberId: id,
              venueId,
              timeBalanceMinutes: afterMins,
              receipt: returnedReceipt || null,
            },
          }));
        }
        if (!wasReplayed) {
          triggerWalletPassSyncIfRelevant(updatedMember || member);
        }
        void fetchMember(undefined, { silent: true });
      },
      { requiredRoles: (isDeduct || isHighValueAdd) ? MANAGER_ROLES : CASHIER_VIEW_ROLES },
    );
  };

  const requestReversal = (retryOverride = null) => {
    const isRetryOverride = Boolean(retryOverride && typeof retryOverride === 'object' && !retryOverride.nativeEvent);
    const targetReceiptId = isRetryOverride && retryOverride.receiptId ? retryOverride.receiptId : reverseReceipt;
    if (!targetReceiptId) return;
    const reason = isRetryOverride && typeof retryOverride.reason === 'string'
      ? retryOverride.reason.trim()
      : cardReason.trim();
    const currentBalance = Number(member?.time_balance_minutes || 0);
    const { slot, id: operation } = isRetryOverride && retryOverride.slot && retryOverride.operationId
      ? { slot: retryOverride.slot, id: retryOverride.operationId }
      : cardOperation('reversal', targetReceiptId, reason);
    openPinPrompt(
      'Manager PIN Required',
      `Reverse This Adjustment On Card #${member.member_number || member.id}?`,
      async (verifiedStaff) => {
        const res = await commanderFetch(`/api/commander/members/${id}`, {
          method: 'PUT',
          headers: buildPinOverrideHeaders(verifiedStaff),
          body: JSON.stringify({
            reverse_receipt_id: targetReceiptId,
            ...(reason ? { card_reason: reason } : {}),
            card_operation_id: operation,
            override_staff_session: verifiedStaff?.sig ? verifiedStaff : undefined,
          }),
        });
        const json = await readJson(res);
        if (!res.ok || !json?.success) {
          if (res.status === 400 || res.status === 403) {
            clearCardOperation(slot);
          }
          const err = new Error(extractErrText(json, 'Reversal Failed'));
          err.status = res.status;
          throw err;
        }

        const payload = apiData(json);
        const updatedMember = payload.member || null;
        const returnedReceipt = payload.receipt || null;
        const wasReplayed = Boolean(payload.replayed);

        clearCardOperation(slot);
        if (updatedMember) {
          setMember((prev) => (prev ? { ...prev, ...updatedMember } : updatedMember));
        }
        if (returnedReceipt) {
          setReceipts((prev) => [returnedReceipt, ...prev.filter((r) => r.id !== returnedReceipt.id)]);
          setLastReceipt(returnedReceipt);
        }
        setReverseReceipt(null);
        setCardReason('');

        const beforeMins = typeof returnedReceipt?.before_minutes === 'number'
          ? returnedReceipt.before_minutes
          : currentBalance;
        const afterMins = typeof returnedReceipt?.after_minutes === 'number'
          ? returnedReceipt.after_minutes
          : (typeof updatedMember?.time_balance_minutes === 'number'
            ? updatedMember.time_balance_minutes
            : currentBalance);
        const toastText = wasReplayed
          ? 'Adjustment Already Applied - Balance Confirmed'
          : `Card Adjustment Reversed (${formatHoursMinutes(beforeMins)} -> ${formatHoursMinutes(afterMins)})`;
        setToast({ type: 'success', text: toastText, receipt: returnedReceipt || null });

        broadcastChange('members');
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('commander:member-balance-updated', {
            detail: {
              memberId: id,
              venueId,
              timeBalanceMinutes: afterMins,
              receipt: returnedReceipt || null,
            },
          }));
        }
        if (!wasReplayed) {
          triggerWalletPassSyncIfRelevant(updatedMember || member);
        }
        void fetchMember(undefined, { silent: true });
      },
      { requiredRoles: MANAGER_ROLES },
    );
  };

  const handleRetryPendingCardOp = () => {
    if (!pendingCardOp || submittingAction) return;
    if (pendingCardOp.action === 'reversal' && pendingCardOp.value) {
      setShowTimeHistory(true);
      setReverseReceipt(String(pendingCardOp.value));
      setCardReason(pendingCardOp.reason || '');
      requestReversal({
        receiptId: String(pendingCardOp.value),
        reason: pendingCardOp.reason || '',
        slot: pendingCardOp.slot,
        operationId: pendingCardOp.operationId,
      });
      return;
    }
    const nextMode = pendingCardOp.action === 'manual_deduct' ? 'deduct' : 'add';
    const nextMins = Number(pendingCardOp.value);
    setShowAddTime(true);
    setTimeAdjustMode(nextMode);
    if (Number.isInteger(nextMins) && nextMins > 0) {
      setAddTimeAmount(String(nextMins));
      setCardReason(pendingCardOp.reason || '');
      requestTimeAdjustment({
        mode: nextMode,
        minutes: nextMins,
        reason: pendingCardOp.reason || '',
        slot: pendingCardOp.slot,
        operationId: pendingCardOp.operationId,
      });
    } else {
      setToast({ type: 'error', text: 'Enter Minutes To Retry Pending Adjustment' });
    }
  };

  const handleDiscardPendingCardOp = () => {
    if (!pendingCardOp) return;
    clearCardOperation(pendingCardOp.slot);
    setToast({ type: 'success', text: 'Pending Adjustment Key Discarded' });
  };

  // Confirm + PIN-protected status transition (Active / Suspended / Banned)
  const requestStatusChange = (newStatus) => {
    if (!member || member.membership_status === newStatus) return;
    const label = formatStatus(newStatus);
    const memberName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'This Member';
    const variant = newStatus === 'banned' ? 'danger' : newStatus === 'suspended' ? 'warning' : 'info';
    const needsManagerRole = newStatus === 'banned'
      || member.membership_status === 'banned'
      || member.membership_status === 'self_excluded';

    requestConfirm(
      `Change ${memberName} Status To ${label}?`,
      () => {
        openPinPrompt(
          needsManagerRole ? 'Manager PIN Required' : 'Staff PIN Required',
          `Confirm Setting Status To ${label}`,
          async (verifiedStaff) => {
            const res = await commanderFetch(`/api/commander/members/${id}`, {
              method: 'PUT',
              headers: buildPinOverrideHeaders(verifiedStaff),
              body: JSON.stringify({
                membership_status: newStatus,
                override_staff_session: verifiedStaff?.sig ? verifiedStaff : undefined,
              }),
            });
            const json = await readJson(res);
            if (!res.ok || !json?.success) {
              const err = new Error(extractErrText(json, 'Failed To Update Status'));
              err.status = res.status;
              throw err;
            }
            setToast({ type: 'success', text: `Member Status Updated To ${label}` });
            await fetchMember();
            broadcastChange('members');
          },
          { requiredRoles: needsManagerRole ? MANAGER_ROLES : CASHIER_VIEW_ROLES },
        );
      },
      { confirmLabel: `Set ${label}`, variant }
    );
  };

  // PIN-protected Staff Notes save
  const requestSaveNotes = () => {
    openPinPrompt(
      'Staff PIN Required',
      'Save Updated Staff Notes To Member Profile',
      async (verifiedStaff) => {
        setSavingNotes(true);
        try {
          const res = await commanderFetch(`/api/commander/members/${id}`, {
            method: 'PUT',
            headers: buildPinOverrideHeaders(verifiedStaff),
            body: JSON.stringify({
              notes: notesDraft,
              override_staff_session: verifiedStaff?.sig ? verifiedStaff : undefined,
            }),
          });
          const json = await readJson(res);
          if (!res.ok || !json?.success) {
            const err = new Error(extractErrText(json, 'Failed To Save Notes'));
            err.status = res.status;
            throw err;
          }
          setMember(previous => previous && String(previous.id) === String(id) ? { ...previous, notes: notesDraft } : previous);
          setNotesEdit(edit => edit === notesDraft ? null : edit);
          setToast({ type: 'success', text: 'Staff Notes Saved' });
          await fetchMember();
          broadcastChange('members');
        } finally {
          setSavingNotes(false);
        }
      },
      { requiredRoles: CASHIER_VIEW_ROLES },
    );
  };

  // Load saved "Set Once" card print preferences, hydrate venue's saved sticker theme, & reconnect any paired printer
  useEffect(() => {
    let active = true;
    import('../../../src/lib/commander/memberCardPrint')
      .then((mod) => {
        if (active) {
          setCardPrintPrefs(mod.getMemberCardPrintPrefs());
          setIncludeCr80Photo(mod.getCardCr80PhotoPref());
        }
        commanderFetch('/api/commander/settings')
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .then((json) => {
            if (active && json?.data) {
              setCardPrintPrefs(mod.hydrateMemberCardPrefsFromSettings(json.data));
              const normalizedIdSec = readIdSecurityFromSettings(json.data);
              setRequireFrontAndBack(normalizedIdSec.require_front_and_back !== false);
              setMinimumAge(normalizedIdSec.minimum_age);
            }
          })
          .catch(() => {});
      })
      .catch(() => {});
    import('../../../src/lib/commander/escposPrinter')
      .then((mod) => {
        if (!active) return;
        const info = mod.getConnectedPrinterInfo();
        if (info?.connected) {
          setPrinterConnected(true);
          setPrinterName(info.name || 'Thermal Printer');
        } else {
          mod.tryReconnectThermalPrinter().then((res) => {
            if (active && res?.connected) {
              setPrinterConnected(true);
              setPrinterName(res.printer?.name || 'Thermal Printer');
            }
          }).catch(() => {});
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const updateCardPrintPrefs = async (patch) => {
    try {
      const mod = await import('../../../src/lib/commander/memberCardPrint');
      const next = mod.setMemberCardPrintPrefs(patch);
      setCardPrintPrefs(next);
      const isManager = hasRole(staffSession, MANAGER_ROLES);
      const venuePatch = {};
      if (patch && (patch.theme === 'dark' || patch.theme === 'light' || patch.theme === 'by_tier')) {
        venuePatch.member_card_theme = patch.theme;
      }
      if (patch && (patch.copies === 1 || patch.copies === 2)) {
        venuePatch.member_card_default_copies = patch.copies;
      }
      if (isManager && Object.keys(venuePatch).length > 0) {
        commanderFetch('/api/commander/settings', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(venuePatch),
        }).catch(() => {});
      }
      setToast({ type: 'success', text: 'Card Printer Preference Saved' });
    } catch {
      setToast({ type: 'error', text: 'Could Not Save Printer Preference' });
    }
  };

  const toggleCr80Photo = async () => {
    try {
      const mod = await import('../../../src/lib/commander/memberCardPrint');
      const next = mod.setCardCr80PhotoPref(!includeCr80Photo);
      setIncludeCr80Photo(next);
      setToast({
        type: 'success',
        text: next ? 'Member Photo Enabled On CR80 Cards' : 'Member Photo Hidden On CR80 Cards',
      });
    } catch {
      setToast({ type: 'error', text: 'Could Not Save Card Photo Preference' });
    }
  };

  const handlePairCardPrinter = async () => {
    try {
      const mod = await import('../../../src/lib/commander/escposPrinter');
      const res = await mod.connectThermalPrinter();
      if (res?.connected) {
        mod.setSilentAutoPrintEnabled(true);
        setPrinterConnected(true);
        setPrinterName(res.printer?.name || 'Thermal Printer');
        const prefMod = await import('../../../src/lib/commander/memberCardPrint');
        setCardPrintPrefs(prefMod.setMemberCardPrintPrefs({ format: '80mm', mode: 'auto' }));
        setToast({ type: 'success', text: `Paired ${res.printer?.name || 'Thermal Printer'} For Auto-Print` });
      } else if (res?.error) {
        setToast({ type: 'error', text: res.error });
      }
    } catch {
      setToast({ type: 'error', text: 'Could Not Pair Thermal Printer On This Device' });
    }
  };

  const handlePrintTempThermalPass = async () => {
    if (!member || printingCard) return;
    setPrintingCard(true);
    try {
      const { autoPrintMemberCard } = await import('../../../src/lib/commander/memberCardPrint');
      const res = await autoPrintMemberCard(member, {
        venueName: venueName || 'Club Commander',
        format: '80mm',
        mode: 'auto',
      });
      if (!res?.printed) {
        setToast({ type: 'error', text: res?.error || 'Could Not Print Temp QR Pass' });
      } else {
        if (member?.id) {
          commanderFetch(`/api/commander/members/${encodeURIComponent(member.id)}/card-actions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'record_print',
              copies: 1,
              theme: res.theme || cardPrintPrefs.theme || 'light',
              format: '80mm',
              method: res.method || 'temp_thermal',
            }),
          })
            .then((r) => (r.ok ? r.json().catch(() => null) : null))
            .then((rec) => {
              if (rec?.data?.member) setMember((prev) => (prev ? { ...prev, ...rec.data.member } : prev));
            })
            .catch(() => {});
        }
        setToast({ type: 'success', text: 'Temp 80mm QR Pass Sent To Thermal Printer' });
      }
    } catch {
      setToast({ type: 'error', text: 'Could Not Print Temp QR Pass' });
    } finally {
      setPrintingCard(false);
    }
  };

  const handleCopyMobilePassLink = async () => {
    if (!member?.id) {
      setToast({ type: 'error', text: 'Member Has No QR Code Assigned Yet' });
      return;
    }
    try {
      const res = await commanderFetch(`/api/commander/members/wallet-pass?memberId=${encodeURIComponent(member.id)}`);
      const json = await readJson(res);
      const passUrl = json?.data?.pass_url;
      if (!res.ok || !passUrl) {
        setToast({ type: 'error', text: json?.error || 'Could Not Generate Digital Member Pass' });
        return;
      }
      const copied = await copyText(passUrl);
      setToast(copied
        ? { type: 'success', text: 'Signed Digital Member Pass Link Copied - Send To Player Phone' }
        : { type: 'error', text: 'Pass Generated. Could Not Copy Link. Use The Member QR Code.' });
    } catch {
      setToast({ type: 'error', text: 'Could Not Generate Digital Member Pass' });
    }
  };

  const buildPrintStationQueueFn = () => (
    canQueuePrintStation && venueId
      ? async (receipt) => {
          const qRes = await commanderFetch('/api/commander/print-jobs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              venue_id: venueId,
              job_type: 'custom',
              title: `Member Card - ${receipt.member_name}`,
              source: 'member_profile',
              receipts: [receipt],
            }),
          });
          const qJson = await readJson(qRes);
          return Boolean(qRes.ok && qJson?.success);
        }
      : undefined
  );

  const handleReplaceLostCard = async () => {
    if (!member || printingCard || submittingAction) return;
    const confirmed = await requestConfirm({
      title: 'Replace Lost Member Card?',
      message: `Revoke ${member.qr_code || 'Current Card'} Immediately And Issue A Brand-New QR Card For ${memberName}? Any Future Scan Of The Old Card Will Flash A Revoked Alert.`,
      confirmLabel: 'Revoke & Issue New Card',
      tone: 'danger',
    });
    if (!confirmed) return;
    openPinPrompt(
      'Verify Staff PIN',
      `Revoke ${member.qr_code || 'Current Card'} And Print A New Replacement Card For ${memberName}?`,
      async (verifiedStaff) => {
        setPrintingCard(true);
        try {
          const res = await commanderFetch(`/api/commander/members/${encodeURIComponent(member.id)}/rotate-qr`, {
            method: 'POST',
            headers: buildPinOverrideHeaders(verifiedStaff),
            body: JSON.stringify({
              reason: 'Lost Card Replaced From Member Profile',
              override_staff_session: verifiedStaff?.sig ? verifiedStaff : undefined,
            }),
          });
          const json = await readJson(res);
          if (!res.ok || !json?.success) {
            const err = new Error(apiError(json, 'Could Not Replace Lost Card'));
            err.status = res.status;
            throw err;
          }
          const rotated = apiData(json);
          const updatedMember = {
            ...member,
            ...(rotated.member || { qr_code: rotated.new_qr }),
            effective_photo_url: rotated.member?.effective_photo_url || member.effective_photo_url || member.photo_url || null,
          };
          setMember(updatedMember);
          setNotesEdit(null);
          broadcastChange('members');
          const { autoPrintMemberCard, getMemberCardPrintPrefs } = await import('../../../src/lib/commander/memberCardPrint');
          const prefs = getMemberCardPrintPrefs();
          const printableMember = linkedProfile
            ? { ...updatedMember, linked_profile: linkedProfile }
            : updatedMember;
          const printRes = await autoPrintMemberCard(printableMember, {
            venueName: venueName || 'Club Commander',
            format: prefs.format,
            mode: prefs.mode,
            theme: prefs.theme,
            density: prefs.density,
            copies: prefs.copies,
            includePhoto: includeCr80Photo,
            queueFn: buildPrintStationQueueFn(),
          });
          if (printRes?.printed) {
            setVerifyScanOpen(true);
            setVerifyScanStatus(null);
            commanderFetch(`/api/commander/members/${encodeURIComponent(updatedMember.id)}/card-actions`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'record_print',
                copies: prefs.copies || 1,
                theme: printRes.theme || prefs.theme,
                format: prefs.format,
                method: printRes.method || 'replace_lost_card',
              }),
            })
              .then((r) => (r.ok ? r.json().catch(() => null) : null))
              .then((rec) => {
                if (rec?.data?.member) setMember((prev) => (prev ? { ...prev, ...rec.data.member } : prev));
              })
              .catch(() => {});
          }
          setToast({
            type: 'success',
            text: printRes?.printed
              ? `Old Card Revoked & New Card (${rotated.new_qr}) Sent To Printer`
              : `Old Card Revoked & New Card Issued (${rotated.new_qr})`,
          });
        } finally {
          setPrintingCard(false);
        }
      },
      { requiredRoles: CASHIER_VIEW_ROLES },
    );
  };

  const handleVerifyStickerScan = (e) => {
    e.preventDefault();
    const raw = verifyScanInput.trim();
    const expectedQr = String(member?.qr_code || member?.member_number || '').trim().toLowerCase();
    const expectedNum = String(member?.member_number || '').trim().toLowerCase();
    if (!raw || !expectedQr) return;
    const normalized = raw.replace(/^.*\/check-in\//i, '').trim().toLowerCase();
    if (normalized === expectedQr || (expectedNum && normalized === expectedNum)) {
      setVerifyScanStatus('ok');
      setToast({ type: 'success', text: 'Fresh Sticker Scan Verified - Crisp & Ready For Club Scanners' });
    } else {
      setVerifyScanStatus('mismatch');
      setToast({ type: 'error', text: 'Scanned Code Does Not Match This Member - Reprint Sticker' });
    }
    setVerifyScanInput('');
  };

  // Zero-popup, "Set Once" auto-print card handler (direct Brother QL / Star TSP100III -> Print Station -> hidden iframe)
  const handlePrintCard = async (overrideMember) => {
    const target = overrideMember && overrideMember.id ? overrideMember : member;
    if (!target || printingCard) return;
    setPrintingCard(true);
    try {
      const { autoPrintMemberCard, getMemberCardPrintPrefs } = await import('../../../src/lib/commander/memberCardPrint');
      const prefs = getMemberCardPrintPrefs();
      setCardPrintPrefs(prefs);
      const printableMember = linkedProfile
        ? { ...target, linked_profile: linkedProfile }
        : target;
      const res = await autoPrintMemberCard(printableMember, {
        venueName: venueName || 'Club Commander',
        format: prefs.format,
        mode: prefs.mode,
        theme: prefs.theme,
        density: prefs.density,
        copies: prefs.copies,
        includePhoto: includeCr80Photo,
        queueFn: buildPrintStationQueueFn(),
      });
      if (!res?.printed) {
        setToast({ type: 'error', text: res?.error || 'Could Not Print Member Card' });
      } else {
        setVerifyScanOpen(true);
        setVerifyScanStatus(null);
        commanderFetch(`/api/commander/members/${encodeURIComponent(target.id)}/card-actions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'record_print',
            copies: prefs.copies || 1,
            theme: res.theme || prefs.theme,
            format: prefs.format,
            method: res.method || '',
          }),
        })
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .then((rec) => {
            if (rec?.data?.member) setMember((prev) => (prev ? { ...prev, ...rec.data.member } : prev));
          })
          .catch(() => {});

        const printedCopies = prefs.copies || 1;
        if (res.method === 'direct' || res.method === 'brother-ql-raster') {
          setPrinterConnected(true);
          if (res.printer?.name) setPrinterName(res.printer.name);
          setToast({ type: 'success', text: `Member Card Auto-Printed (${printedCopies} ${printedCopies === 1 ? 'Copy' : 'Copies'})` });
        } else if (res.method === 'print_station') {
          setToast({ type: 'success', text: 'Member Card Sent To Print Station' });
        } else {
          setToast({ type: 'success', text: 'Member Card Sent To Printer' });
        }
      }
    } catch {
      setToast({ type: 'error', text: 'Could Not Prepare Member Card For Printing' });
    } finally {
      setPrintingCard(false);
    }
  };

  const handleOpenAnnualWinLossStatement = async () => {
    if (!id || !venueId || !canViewCashierStatements || loadingWinLoss) return;
    setLoadingWinLoss(true);
    try {
      const qs = new URLSearchParams({
        venue_id: String(venueId),
        tax_year: String(winLossYear),
        format: 'html',
      });
      const res = await commanderFetch(
        `/api/commander/members/${encodeURIComponent(String(id))}/win-loss-statement?${qs.toString()}`
      );
      if (!res.ok) {
        const errJson = await readJson(res);
        setToast({
          type: 'error',
          text: apiError(errJson, 'Could Not Generate Annual CPA Win/Loss Statement'),
        });
        return;
      }
      const html = await res.text();
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const dlUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = dlUrl;
      anchor.download = `commander-win-loss-${winLossYear}-${String(id).slice(0, 8)}.html`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(dlUrl);
      setToast({
        type: 'success',
        text: 'Annual CPA Win/Loss Statement Downloaded',
      });
    } catch {
      setToast({
        type: 'error',
        text: 'Network Error Generating Annual CPA Win/Loss Statement',
      });
    } finally {
      setLoadingWinLoss(false);
    }
  };

  const m = member;
  const memberName = m ? `${m.first_name || ''} ${m.last_name || ''}`.trim() : '';
  const tierColor = m ? (TIER_COLORS[m.membership_tier] || '#BDD0E2') : '#BDD0E2';
  const planStatus = membershipPlanStatus(m);
  const statusColor = m ? (STATUS_COLORS[planStatus] || '#BDD0E2') : '#BDD0E2';
  const timeHours = m ? Math.floor((m.time_balance_minutes || 0) / 60) : 0;
  const timeMin = m ? (m.time_balance_minutes || 0) % 60 : 0;
  const parsedAddMinutes = Number(addTimeAmount);
  const isHighValueAdd = timeAdjustMode === 'add'
    && Number.isInteger(parsedAddMinutes)
    && parsedAddMinutes >= managerThresholdMinutes;
  const isBanned = m?.membership_status === 'banned';
  const isSuspended = m?.membership_status === 'suspended';
  const isExcluded = Boolean(rgStatus?.is_excluded);
  const isLimitReached = Boolean(rgStatus?.limit_reached);
  const exclusionExpiry = rgStatus?.exclusion?.expires_at
    ? new Date(rgStatus.exclusion.expires_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : 'Permanent';
  const hasFrontIdImage = Boolean(m?.id_front_storage_path || m?.has_id_front);
  const hasBackIdImage = Boolean(m?.id_back_storage_path || m?.has_id_back);
  const hasWaiverImage = Boolean(m?.waiver_signature_storage_path || m?.has_waiver_signature);
  const hasIdCardImages = Boolean(hasFrontIdImage || hasBackIdImage || m?.id_images_captured_at);
  const hasAnyIdImages = Boolean(hasIdCardImages || hasWaiverImage);
  // The server decides expiry by the venue's calendar day (id_expired,
  // src/lib/commander/memberIdExpiry.js); the device date is not the room's.
  const isMemberIdExpired = m?.id_expired === true;
  const isPassportMember = String(m?.id_type || '').toLowerCase() === 'passport';
  const isMissingRequiredIdImages = Boolean(
    m
    && requireFrontAndBack
    && (canCaptureClubIdImages || canViewClubIdImages)
    && (isPassportMember ? !hasFrontIdImage : (!hasFrontIdImage || !hasBackIdImage))
  );
  const displayIdNumber = canViewClubIdImages
    ? (m?.id_number || m?.id_number_masked || (m?.has_id_on_file ? 'ID On File' : null))
    : (m?.id_number_masked || ((m?.has_id_on_file || hasIdCardImages) ? 'ID On File' : null));
  const idImagesStatusLabel = hasFrontIdImage && hasBackIdImage
    ? 'Front & Back On File'
    : hasFrontIdImage
      ? 'Front On File'
      : hasBackIdImage
        ? 'Back On File'
        : m?.id_images_captured_at
          ? 'ID Images On File'
          : hasWaiverImage
            ? 'Waiver On File'
            : 'No ID Images On File';

  return (
    <CommanderLayout title={memberName || 'Member'} backHref="/commander/members">
      <>
        <SEOHead
          title="Commander - Member Profile"
          description="Club Commander Poker Room Management Tool."
          noindex={true}
        />

        {loading ? (
          <div style={{ minHeight: '80vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#040D18' }}>
            <Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin" />
          </div>
        ) : loadError ? (
          <div className="min-h-screen bg-[#040D18] p-4">
            <LoadError message={loadError} onRetry={() => fetchMember()}>
              <SatinButton variant="secondary"
                type="button"
                onClick={() => returnToPreviousPage(router, '/commander/members')}
                className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 text-[#F2F7FF] rounded-lg text-sm font-medium"
              >
                <ArrowLeft className="w-4 h-4" /> Back
              </SatinButton>
            </LoadError>
          </div>
        ) : !m ? (
          <div className="min-h-screen bg-[#040D18] flex flex-col items-center justify-center p-6 text-center">
            <Users className="w-12 h-12 text-[#7F97B0] mb-3" />
            <h2 className="text-xl font-bold text-[#F2F7FF] mb-2">Member Not Found</h2>
            <p className="text-sm text-[#BDD0E2] mb-5">This Member Record Could Not Be Located At Your Venue.</p>
            <div className="flex gap-3">
              <SatinButton variant="secondary"
                type="button"
                onClick={() => returnToPreviousPage(router, '/commander/members')}
                className="px-5 py-2.5 text-[#F2F7FF] rounded-lg text-sm font-semibold"
              >
                Back
              </SatinButton>
              <SatinButton variant="primary"
                type="button"
                onClick={() => fetchMember()}
                className="px-5 py-2.5 text-white rounded-lg text-sm font-semibold"
              >
                Try Again
              </SatinButton>
            </div>
          </div>
        ) : (
          <div className="min-h-screen bg-[#040D18] text-[#F2F7FF] font-sans pb-12">
            {/* Header Bar */}
            <PageBar
              title={memberName || 'Member'}
              summary="Complete 360-Degree Member Profile: Membership Access, Earned Rewards, Status, Responsible Gaming Checks, Time And Comp Balances, Session History, Cashier Transactions, Tournament Results, And Editable Staff Notes."
              className="bg-[#0A1829] border-b border-[#445E77] px-4 py-1.5"
              innerClassName="max-w-4xl mx-auto"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold px-2.5 py-1 rounded" style={{ backgroundColor: `${tierColor}20`, color: tierColor }}>
                  {formatTier(m.membership_tier)}
                </span>
                {m.earned_tier_label && (
                  <span
                    data-testid="member-profile-earned-tier-pill"
                    className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded bg-[#1054AE]/25 border border-[#1054AE]/60 text-[#F2F7FF]"
                  >
                    <Award className="w-3.5 h-3.5" aria-hidden="true" />
                    {m.earned_tier_label}
                  </span>
                )}
                {planStatus && (
                  <span className="text-xs font-bold px-2.5 py-1 rounded" style={{ backgroundColor: `${statusColor}20`, color: statusColor }}>
                    {formatStatus(planStatus)}
                  </span>
                )}
                {isExcluded && (
                  <span className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded bg-[#EF4444]/20 text-[#EF4444]">
                    <ShieldAlert className="w-3.5 h-3.5" /> Self-Excluded
                  </span>
                )}
                {isBanned && (
                  <span className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded bg-[#EF4444]/20 text-[#EF4444]">
                    <Ban className="w-3.5 h-3.5" /> Banned
                  </span>
                )}
                {m.waiver_signed_at && (
                  <span
                    data-testid="waiver-signed-badge"
                    className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1 rounded bg-[#1054AE]/25 border border-[#1054AE]/60 text-[#F2F7FF]"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" /> Club Rules &amp; Waiver Signed
                  </span>
                )}
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {canViewCashierStatements && (
                    <div className="inline-flex items-center gap-1.5" data-testid="member-win-loss-controls">
                      <select
                        value={winLossYear}
                        onChange={(e) => setWinLossYear(Number(e.target.value))}
                        aria-label="Annual Win/Loss Statement Tax Year"
                        className="min-h-[44px] px-2.5 py-1.5 rounded-lg bg-[#132A42] border border-[#5A7590] text-xs font-semibold text-[#F2F7FF]"
                      >
                        {[0, 1, 2, 3].map((offset) => {
                          const yr = new Date().getFullYear() - offset;
                          return <option key={yr} value={yr}>{yr}</option>;
                        })}
                      </select>
                      <SatinButton
                        variant="secondary"
                        type="button"
                        size="sm"
                        disabled={loadingWinLoss}
                        onClick={handleOpenAnnualWinLossStatement}
                        data-testid="member-annual-win-loss-btn"
                        className="min-h-[44px] px-3 inline-flex items-center gap-1.5 text-xs font-semibold"
                      >
                        {loadingWinLoss ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <FileText className="w-3.5 h-3.5" aria-hidden="true" />}
                        Annual CPA Win/Loss Statement
                      </SatinButton>
                    </div>
                  )}
                  <SatinButton
                    variant="secondary"
                    type="button"
                    size="sm"
                    onClick={() => setShowCardModal(true)}
                    className="min-h-[44px] inline-flex items-center gap-1.5 text-xs"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print Member Card
                  </SatinButton>
                  <SatinButton
                    variant="primary"
                    type="button"
                    size="sm"
                    onClick={() => handlePrintCard()}
                    disabled={printingCard}
                    className="inline-flex items-center gap-1.5 text-xs"
                  >
                    {printingCard ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
                    {printingCard ? 'Printing...' : 'Reprint Card'}
                  </SatinButton>
                </div>
              </div>
            </PageBar>

            <div className="max-w-4xl mx-auto">
              {/* Compliance / Ban / Exclusion Banner */}
              {(isBanned || isSuspended || isExcluded || isLimitReached || rgError) && (
                <div className="px-4 pt-4 space-y-2">
                  {(isBanned || isExcluded) && (
                    <div className="bg-[#EF4444]/15 border border-[#EF4444]/50 rounded-xl p-3.5 flex items-start gap-3" role="alert">
                      <ShieldAlert className="w-5 h-5 text-[#EF4444] flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="text-sm font-bold text-[#EF4444]">
                          {isExcluded ? 'Active Self-Exclusion - Do Not Seat' : 'Member Is Banned - Do Not Seat'}
                        </p>
                        {isExcluded && (
                          <p className="text-xs text-[#F2F7FF] mt-0.5">
                            Exclusion Expires: {exclusionExpiry}
                            {rgStatus?.exclusion?.reason ? ` (${rgStatus.exclusion.reason})` : ''}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                  {isSuspended && !isBanned && (
                    <div className="bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-xl p-3 flex items-center gap-2.5" role="alert">
                      <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                      <p className="text-xs font-semibold text-[#F2F7FF]">Member Account Is Currently Suspended</p>
                    </div>
                  )}
                  {isLimitReached && (
                    <div className="bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-xl p-3 flex items-center gap-2.5" role="alert">
                      <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                      <p className="text-xs font-semibold text-[#F2F7FF]">
                        Responsible Gaming Spending Limit Reached ({rgStatus?.limit_type || 'Daily'})
                      </p>
                    </div>
                  )}
                  {rgError && !isExcluded && (
                    <div className="bg-[#132A42] border border-[#445E77] rounded-xl p-2.5 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                      <p className="text-xs text-[#BDD0E2]">Responsible Gaming Check Unavailable - Verify Manually Before Seating</p>
                    </div>
                  )}
                </div>
              )}

              {/* Non-Blocking Expired-ID / Missing-ID Banner */}
              {(isMemberIdExpired || isMissingRequiredIdImages) && (
                <div className="px-4 pt-3">
                  <div
                    role="status"
                    data-testid="member-id-compliance-banner"
                    className="bg-[#0A1829] border border-[#EF4444]/60 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#F2F7FF]">
                          {isMemberIdExpired && isMissingRequiredIdImages
                            ? 'Member ID Is Expired And Missing Required ID Images'
                            : isMemberIdExpired
                              ? `Member ID Expired On ${formatSafeDate(m.id_expiry)}`
                              : 'Missing Required Front Or Back ID Images On File'}
                        </p>
                        <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                          Capture An Updated ID Scan At The Front Desk To Keep Club Compliance Records Current.
                        </p>
                      </div>
                    </div>
                    {canCaptureClubIdImages && (
                      <SatinButton
                        type="button"
                        variant="primary"
                        size="sm"
                        data-testid="banner-rescan-id-button"
                        disabled={uploadingIdImages}
                        onClick={() => {
                          setTab('overview');
                          handleRequestIdCapture();
                        }}
                        className="min-h-[44px] sm:min-h-[40px] px-3 text-xs font-semibold shrink-0"
                      >
                        <ScanLine className="w-3.5 h-3.5" /> Scan / Update ID
                      </SatinButton>
                    )}
                  </div>
                </div>
              )}

              {/* Quick Thermal Print Strip (1-Tap Reprint Last Receipt / Seat Card / QR Card) */}
              <div className="px-4 pt-4">
                <MemberQuickReprintStrip
                  member={m}
                  venueName={venueName || 'Club Commander'}
                  venueLogoUrl={venueReceiptLogo || ''}
                  latestReceipt={receipts[0] || lastReceipt || transactions[0] || null}
                  onPrintLastReceipt={receipts[0] || lastReceipt ? handlePrintTimeSlip : undefined}
                  onPrintMemberQr={() => handlePrintCard()}
                  onToast={setToast}
                />
              </div>

              {/* Member Summary Card */}
              <div className="p-4">
                <div className="bg-gradient-to-br from-[#0A1829] to-[#132A42] border border-[#5A7590] rounded-2xl p-5">
                  <div className="flex items-start gap-4">
                    <div className="w-16 h-16 rounded-full bg-[#0C55C0]/20 flex items-center justify-center flex-shrink-0 overflow-hidden border border-[#445E77]">
                      {(m.effective_photo_url || linkedProfile?.avatar_url || m.photo_url) ? (
                        <img src={m.effective_photo_url || linkedProfile?.avatar_url || m.photo_url} alt={memberName} className="w-16 h-16 rounded-full object-cover" />
                      ) : (
                        <Users className="w-8 h-8 text-[#F2F7FF]" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <h2 className="text-lg font-bold text-[#F2F7FF] truncate">{memberName}</h2>
                      <p className="text-xs font-mono text-[#F2F7FF]">
                        Member #{m.member_number || '--'}
                        {m.user_id ? ' · Player Account Linked' : ''}
                      </p>
                      {m.phone && <p className="text-sm text-white mt-1">{m.phone}</p>}
                      {m.email && <p className="text-sm text-[#BDD0E2] truncate">{m.email}</p>}
                      {m.date_of_birth && (
                        <p className="text-xs text-[#BDD0E2] mt-1">
                          DOB: {formatSafeDate(m.date_of_birth)}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Balances */}
                  <div className="grid grid-cols-3 gap-3 mt-5">
                    <div className="bg-black/20 rounded-xl p-3 text-center">
                      <Clock className="w-5 h-5 text-[#F2F7FF] mx-auto mb-1" />
                      <p className="text-lg font-bold text-white">{timeHours}h {timeMin}m</p>
                      <p className="text-[10px] text-[#BDD0E2]">Time Balance</p>
                    </div>
                    <div className="bg-black/20 rounded-xl p-3 text-center">
                      <DollarSign className="w-5 h-5 text-[#F2F7FF] mx-auto mb-1" />
                      <p className="text-lg font-bold text-white">${Number(m.comp_balance || 0).toFixed(2)}</p>
                      <p className="text-[10px] text-[#BDD0E2]">Comp Balance</p>
                    </div>
                    <div className="bg-black/20 rounded-xl p-3 text-center">
                      <Calendar className="w-5 h-5 text-[#F2F7FF] mx-auto mb-1" />
                      <p className="text-lg font-bold text-white">{m.total_visits || 0}</p>
                      <p className="text-[10px] text-[#BDD0E2]">Total Visits</p>
                    </div>
                  </div>
                  <MemberLeagueBadges memberId={m.id} userId={m.user_id} name={[m.first_name, m.last_name].filter(Boolean).join(' ')} className="mt-3 justify-center" />
                </div>
              </div>

              {/* Quick Actions */}
              <div className="px-4 flex flex-wrap gap-2">
                <SatinButton variant="primary"
                  type="button"
                  onClick={() => { setReverseReceipt(null); setShowAddTime(!showAddTime); }}
                  className="flex-1 min-w-[130px] py-3 rounded-xl text-white text-sm font-semibold flex items-center justify-center gap-1.5 active:bg-[#0A4AA8]"
                >
                  <Plus className="w-4 h-4" /> Add Time
                </SatinButton>
                <SatinButton variant="primary"
                  type="button"
                  onClick={() => router.push(`/commander/comps?member_id=${encodeURIComponent(id)}`)}
                  className="flex-1 min-w-[130px] py-3 rounded-xl text-white text-sm font-semibold flex items-center justify-center gap-1.5 active:bg-[#22558D]"
                >
                  <DollarSign className="w-4 h-4" /> Award Comp
                </SatinButton>
                <SatinButton variant="secondary"
                  type="button"
                  onClick={() => router.push(`/commander/cashier?action=membership&member_id=${encodeURIComponent(id)}`)}
                  className="py-3 px-4 rounded-xl hover:bg-[#1B3753] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-1.5"
                >
                  <CreditCard className="w-4 h-4" /> Cashier
                </SatinButton>
                <SatinButton variant="secondary"
                  type="button"
                  disabled={printingCard}
                  onClick={handlePrintTempThermalPass}
                  className="py-3 px-4 rounded-xl hover:bg-[#1B3753] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-1.5"
                >
                  <QrCode className="w-4 h-4" /> Temp QR Pass
                </SatinButton>
                <SatinButton variant="secondary"
                  type="button"
                  onClick={handleCopyMobilePassLink}
                  className="py-3 px-4 rounded-xl hover:bg-[#1B3753] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-1.5"
                >
                  <ExternalLink className="w-4 h-4" /> Mobile Pass Link
                </SatinButton>
                <SatinButton variant="secondary"
                  type="button"
                  disabled={printingCard || submittingAction}
                  onClick={handleReplaceLostCard}
                  className="py-3 px-4 rounded-xl hover:bg-[#1B3753] text-[#F2F7FF] text-sm font-semibold flex items-center justify-center gap-1.5"
                >
                  <RefreshCw className="w-4 h-4" /> Replace Lost Card
                </SatinButton>
              </div>

              {/* Status Controls (Ban / Suspend / Reinstate) */}
              <div className="px-4 mt-2 flex flex-wrap items-center gap-2">
                <span className="text-xs text-[#9FB3C8] font-medium mr-1">Account Status:</span>
                {m.membership_status !== 'active' && (
                  <SatinButton variant="primary"
                    type="button"
                    disabled={submittingAction}
                    onClick={() => requestStatusChange('active')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-semibold hover:bg-[#1054AE]/30 disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5" /> Reinstate Active
                  </SatinButton>
                )}
                {m.membership_status !== 'suspended' && (
                  <SatinButton variant="primary"
                    type="button"
                    disabled={submittingAction}
                    onClick={() => requestStatusChange('suspended')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-semibold hover:bg-[#1054AE]/25 disabled:opacity-50"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" /> Suspend
                  </SatinButton>
                )}
                {m.membership_status !== 'banned' && (
                  <SatinButton variant="danger"
                    type="button"
                    disabled={submittingAction}
                    onClick={() => requestStatusChange('banned')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#EF4444]/40 text-[#EF4444] text-xs font-semibold hover:bg-[#EF4444]/25 disabled:opacity-50"
                  >
                    <Ban className="w-3.5 h-3.5" /> Ban Member
                  </SatinButton>
                )}
                {String(staffSession?.role || '').trim().toLowerCase() === 'owner' && (
                  <SatinButton
                    variant="danger"
                    type="button"
                    disabled={submittingAction}
                    onClick={() => setShowLawfulErasure(true)}
                    data-testid="member-open-lawful-erasure-btn"
                    className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                    Lawful Data Erasure
                  </SatinButton>
                )}
              </div>

              {/* Unconfirmed Card Time Pending Operation Recovery Banner */}
              {pendingCardOp && !showAddTime && (
                <div className="px-4 mt-3">
                  <div
                    role="alert"
                    data-testid="card-time-recovery-banner"
                    className="bg-[#0A1829] border border-[#1054AE]/60 rounded-xl p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#F2F7FF]">
                          Previous Adjustment Unconfirmed - Retry Safely With Same Key Or Discard
                        </p>
                        <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                          {pendingCardOp.action === 'reversal'
                            ? `Pending Reversal (${String(pendingCardOp.operationId || '').slice(0, 8)})`
                            : `${pendingCardOp.action === 'manual_deduct' ? 'Deduct' : 'Add'} ${pendingCardOp.value ? `${pendingCardOp.value}m ` : ''}(${String(pendingCardOp.operationId || '').slice(0, 8)})`}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <SatinButton
                        variant="primary"
                        size="sm"
                        type="button"
                        disabled={submittingAction}
                        onClick={handleRetryPendingCardOp}
                        className="inline-flex items-center gap-1.5 text-xs"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Retry Safely
                      </SatinButton>
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        disabled={submittingAction}
                        onClick={handleDiscardPendingCardOp}
                        className="text-xs"
                      >
                        Discard Pending Key
                      </SatinButton>
                    </div>
                  </div>
                </div>
              )}

              {/* Time Adjustment Panel (PIN-protected Add / High-Value & Deduct Manager-Gated) */}
              {showAddTime && (
                <div className="px-4 mt-3">
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-white">
                        {timeAdjustMode === 'deduct' ? 'Deduct Time (Minutes)' : 'Add Time (Minutes)'}
                      </p>
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                          timeAdjustMode === 'deduct'
                            ? 'text-[#EF4444]'
                            : isHighValueAdd
                              ? 'px-2 py-0.5 rounded-md bg-[#1054AE]/15 border border-[#1054AE]/60 text-[#F2F7FF]'
                              : 'text-[#F2F7FF]'
                        }`}
                      >
                        <Lock className="w-3 h-3" />
                        {timeAdjustMode === 'deduct'
                          ? 'Manager PIN Required'
                          : isHighValueAdd
                            ? `Manager PIN Required (${managerThresholdMinutes}m+ Threshold)`
                            : 'Staff PIN Required'}
                      </span>
                    </div>

                    <div className="flex items-center gap-2" role="group" aria-label="Time Adjustment Mode">
                      <SatinChip
                        selected={timeAdjustMode === 'add'}
                        onClick={() => setTimeAdjustMode('add')}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold"
                      >
                        <Plus className="w-3.5 h-3.5" /> Add Time
                      </SatinChip>
                      <SatinChip
                        selected={timeAdjustMode === 'deduct'}
                        tone="danger"
                        onClick={() => setTimeAdjustMode('deduct')}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold"
                      >
                        <Minus className="w-3.5 h-3.5" /> Deduct Time
                      </SatinChip>
                    </div>

                    {timeAdjustMode === 'deduct' && (
                      <p className="text-xs text-[#BDD0E2]">
                        Current Balance: {formatHoursMinutes(m.time_balance_minutes || 0)} - Manager PIN Required
                      </p>
                    )}

                    <div className="grid grid-cols-4 gap-2">
                      {[30, 60, 120, 180].map((mins) => (
                        <SatinButton
                          variant={
                            addTimeAmount === String(mins)
                              ? (timeAdjustMode === 'deduct' ? 'danger' : 'primary')
                              : 'secondary'
                          }
                          key={mins}
                          type="button"
                          onClick={() => setAddTimeAmount(String(mins))}
                          className={`px-1.5 py-2 rounded-lg text-sm font-medium ${addTimeAmount === String(mins) ? 'text-white' : 'text-[#F2F7FF]'}`}
                        >
                          {mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                        </SatinButton>
                      ))}
                    </div>

                    <div className="flex gap-2">
                      <input
                        type="number"
                        min="1"
                        value={addTimeAmount}
                        onChange={(e) => setAddTimeAmount(e.target.value)}
                        placeholder="Custom Minutes"
                        className="flex-1 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE]"
                      />
                      <SatinButton
                        variant={timeAdjustMode === 'deduct' ? 'danger' : 'primary'}
                        type="button"
                        onClick={() => requestTimeAdjustment()}
                        disabled={submittingAction}
                        className="px-4 py-2 rounded-lg text-white text-sm font-semibold disabled:opacity-50"
                      >
                        {timeAdjustMode === 'deduct'
                          ? 'Deduct With Manager PIN'
                          : isHighValueAdd
                            ? 'Add With Manager PIN'
                            : 'Add With PIN'}
                      </SatinButton>
                    </div>

                    <label className="block text-sm text-white">Reason (Optional)
                      <input
                        className="block w-full mt-1 px-3 py-2 rounded-lg bg-[#132A42] border border-[#5A7590] text-white text-sm focus:outline-none focus:border-[#1054AE]"
                        maxLength={240}
                        placeholder="Optional Note"
                        value={cardReason}
                        onChange={(e) => setCardReason(e.target.value)}
                      />
                    </label>

                    {pendingCardOp && (
                      <div
                        role="alert"
                        data-testid="card-time-recovery-banner"
                        className="rounded-xl bg-[#040D18] border border-[#1054AE]/60 p-3 space-y-2"
                      >
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" aria-hidden="true" />
                          <p className="text-xs font-bold text-[#F2F7FF]">
                            Previous Adjustment Unconfirmed - Retry Safely With Same Key Or Discard
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <SatinButton
                            variant="primary"
                            size="sm"
                            type="button"
                            disabled={submittingAction}
                            onClick={handleRetryPendingCardOp}
                            className="inline-flex items-center gap-1.5 text-xs"
                          >
                            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> Retry Safely
                          </SatinButton>
                          <SatinButton
                            variant="secondary"
                            size="sm"
                            type="button"
                            disabled={submittingAction}
                            onClick={handleDiscardPendingCardOp}
                            className="text-xs"
                          >
                            Discard Pending Key
                          </SatinButton>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Latest Confirmed Receipt Quick Print Bar */}
              {lastReceipt && (
                <div className="px-4 mt-3">
                  <div className="bg-[#0A1829] border border-[#1054AE]/60 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#F2F7FF]">Last Card Time Receipt</p>
                      <p className="text-xs text-[#BDD0E2]">
                        {formatHoursMinutes(lastReceipt.before_minutes)} -&gt; {formatHoursMinutes(lastReceipt.after_minutes)}
                        {lastReceipt.reason ? ` - ${lastReceipt.reason}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <SatinButton
                        variant="primary"
                        size="sm"
                        type="button"
                        onClick={() => handlePrintTimeSlip(lastReceipt)}
                        className="inline-flex items-center gap-1.5 text-xs"
                      >
                        <Printer className="w-3.5 h-3.5" /> Print Slip
                      </SatinButton>
                      <button
                        type="button"
                        onClick={() => setLastReceipt(null)}
                        aria-label="Dismiss Receipt Banner"
                        className="p-1.5 rounded-lg bg-transparent text-[#BDD0E2] hover:text-[#F2F7FF]"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Collapsible Satin Card Time History & Inline Reversal */}
              {(receipts.length > 0 || showTimeHistory) && (
                <div className="px-4 mt-4" ref={cardTimeHistoryRef}>
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4">
                    <button
                      type="button"
                      onClick={() => setShowTimeHistory((v) => !v)}
                      aria-expanded={showTimeHistory}
                      className="w-full flex items-center justify-between gap-2 text-left bg-transparent"
                    >
                      <span className="inline-flex items-center gap-2 text-sm font-bold text-[#F2F7FF]">
                        <Clock className="w-4 h-4 text-[#F2F7FF]" />
                        <span>Card Time History</span>
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                          {receipts.length}
                        </span>
                      </span>
                      {showTimeHistory
                        ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" />
                        : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />}
                    </button>

                    {showTimeHistory && (
                      receipts.length === 0 ? (
                        <p className="mt-3 text-xs text-[#BDD0E2]">No Card Time Adjustments Recorded Yet.</p>
                      ) : (
                        <ul className="mt-3 space-y-2.5">
                          {receipts.map((receipt) => {
                            const deltaMins = (Number(receipt.after_minutes) || 0) - (Number(receipt.before_minutes) || 0);
                            const isPositive = deltaMins >= 0;
                            const deltaLabel = deltaMins > 0 ? `+${deltaMins}m` : `${deltaMins}m`;
                            const isReversed = receipts.some((r) => r.reverses_id === receipt.id);
                            const canReverse = receipt.kind === 'manual' && !isReversed;
                            const isSelectedForReversal = reverseReceipt === receipt.id;
                            const isHighlighted = Boolean(highlightedReceiptId && String(receipt.id) === String(highlightedReceiptId));
                            return (
                              <li
                                key={receipt.id}
                                data-card-time-receipt-id={receipt.id}
                                className={`rounded-xl p-3 space-y-2 border ${
                                  isHighlighted
                                    ? 'bg-[#132A42] border-[#1054AE] ring-2 ring-[#1054AE]/60'
                                    : 'bg-[#040D18] border-[#445E77]/80'
                                }`}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                                    <span
                                      className={`inline-flex items-center px-2 py-0.5 rounded-md text-xs font-bold border ${
                                        isPositive
                                          ? 'bg-[#1054AE]/25 border-[#1054AE]/60 text-[#F2F7FF]'
                                          : 'bg-[#EF4444]/15 border-[#EF4444]/50 text-[#EF4444]'
                                      }`}
                                    >
                                      {deltaLabel}
                                    </span>
                                    <span className="text-sm font-semibold text-[#F2F7FF]">
                                      {formatHoursMinutes(receipt.before_minutes)} -&gt; {formatHoursMinutes(receipt.after_minutes)}
                                    </span>
                                    {isHighlighted && (
                                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-[#1054AE]/25 border border-[#1054AE] text-[#F2F7FF]">
                                        Highlighted
                                      </span>
                                    )}
                                    {receipt.kind === 'reversal' && (
                                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[#BDD0E2]">
                                        Reversal
                                      </span>
                                    )}
                                    {isReversed && (
                                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[#9FB3C8]">
                                        Reversed
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <SatinButton
                                      variant="secondary"
                                      size="sm"
                                      type="button"
                                      onClick={() => handlePrintTimeSlip(receipt)}
                                      className="inline-flex items-center gap-1 text-xs"
                                    >
                                      <Printer className="w-3.5 h-3.5" /> Print Slip
                                    </SatinButton>
                                    {canReverse && (
                                      <SatinButton
                                        variant="danger"
                                        size="sm"
                                        type="button"
                                        onClick={() => {
                                          setReverseReceipt(isSelectedForReversal ? null : receipt.id);
                                          setCardReason('');
                                          setShowAddTime(false);
                                        }}
                                        className="inline-flex items-center gap-1 text-xs"
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" /> Reverse
                                      </SatinButton>
                                    )}
                                  </div>
                                </div>

                                <div className="space-y-0.5">
                                  <p className="text-xs text-[#F2F7FF]">
                                    {receipt.reason || 'Card Time Adjustment'}
                                  </p>
                                  <p className="text-[11px] text-[#9FB3C8]">
                                    {receipt.created_at ? new Date(receipt.created_at).toLocaleString() : '--'} · {receipt.actor_name || 'System'}
                                  </p>
                                </div>

                                {isSelectedForReversal && (
                                  <div className="mt-2 pt-2.5 border-t border-[#445E77]/70 space-y-2.5">
                                    <div className="flex items-center justify-between text-xs">
                                      <span className="font-semibold text-[#F2F7FF]">Reverse Adjustment</span>
                                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#EF4444]">
                                        <Lock className="w-3 h-3" /> Manager PIN Required
                                      </span>
                                    </div>
                                    <label className="block text-xs text-[#BDD0E2]">
                                      Reason For Reversal (Optional)
                                      <input
                                        className="block w-full mt-1 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm focus:outline-none focus:border-[#1054AE]"
                                        placeholder="Optional Note"
                                        value={cardReason}
                                        maxLength={240}
                                        onChange={(e) => setCardReason(e.target.value)}
                                      />
                                    </label>
                                    <div className="flex items-center justify-end gap-2">
                                      <SatinButton
                                        variant="secondary"
                                        size="sm"
                                        type="button"
                                        onClick={() => { setReverseReceipt(null); setCardReason(''); }}
                                        disabled={submittingAction}
                                        className="text-xs"
                                      >
                                        Cancel
                                      </SatinButton>
                                      <SatinButton
                                        variant="danger"
                                        size="sm"
                                        type="button"
                                        disabled={submittingAction}
                                        onClick={() => requestReversal()}
                                        className="text-xs"
                                      >
                                        Reverse With Manager PIN
                                      </SatinButton>
                                    </div>
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      )
                    )}
                  </div>
                </div>
              )}

              {/* Tabs */}
              <div className="mt-4 border-b border-[#445E77] flex overflow-x-auto px-4">
                {TABS.filter(t => t.id !== 'transactions' || hasRole(staffSession, CASHIER_VIEW_ROLES)).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors ${
                      tab === t.id ? 'text-[#F2F7FF] border-[#1054AE]' : 'text-[#BDD0E2] border-transparent hover:text-[#F2F7FF]'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="p-4">
                {/* Overview */}
                {tab === 'overview' && (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <InfoRow label="Member Since" value={m.created_at ? new Date(m.created_at).toLocaleDateString() : 'N/A'} />
                      <InfoRow label="Last Visit" value={m.last_visit ? new Date(m.last_visit).toLocaleDateString() : 'Never'} />
                      <InfoRow label="Total Hours" value={`${Number(m.total_hours_played || 0).toFixed(1)}h`} />
                      <InfoRow label="ID Type" value={(m.id_type || 'N/A').replace(/_/g, ' ')} />
                      {displayIdNumber && <InfoRow label="ID Number" value={displayIdNumber} />}
                      {m.id_state && <InfoRow label="ID State" value={m.id_state} />}
                      {m.id_expiry && <InfoRow label="ID Expiry" value={formatSafeDate(m.id_expiry)} />}
                      {m.waiver_signed_at && (
                        <InfoRow
                          label="Club Rules & Waiver"
                          value={`Signed ${formatSafeDate(m.waiver_signed_at)}${m.waiver_version ? ` (${m.waiver_version})` : ''}`}
                        />
                      )}
                      <div className="pt-1"><MembershipFormButton member={m} /></div>
                      {m.membership_expires && <InfoRow label="Membership Expires" value={new Date(m.membership_expires).toLocaleDateString()} />}
                      {m.last_edited_by && (
                        <InfoRow
                          label="Last Edited By"
                          value={`${m.last_edited_by}${m.last_edited_at ? ` (${new Date(m.last_edited_at).toLocaleDateString()})` : ''}`}
                        />
                      )}
                    </div>

                    <MembershipLifecyclePanel
                      venueId={venueId}
                      memberId={m.id}
                      canManage={hasRole(staffSession, MANAGER_ROLES)}
                      onChanged={() => fetchMember({ silent: true })}
                    />
                    <MemberLoyaltyPanel
                      venueId={venueId}
                      memberId={m.id}
                      canDesk={hasRole(staffSession, CASHIER_VIEW_ROLES)}
                    />
                    {/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(m.id || '')) && (
                      <MemberArenaFlywheelPanel
                        memberId={m.id}
                        venueId={venueId}
                      />
                    )}

                    {(canViewClubIdImages || canCaptureClubIdImages) && (
                      <div
                        data-testid="club-id-images-card"
                        className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                            <h3 className="text-sm font-bold text-[#F2F7FF]">Club ID Images</h3>
                          </div>
                          <span className="text-xs font-semibold px-2.5 py-0.5 rounded bg-[#132A42] border border-[#445E77] text-[#F2F7FF]">
                            {idImagesStatusLabel}
                          </span>
                        </div>

                        {hasAnyIdImages && !canViewClubIdImages ? (
                          <p
                            data-testid="profile-id-restricted-notice"
                            className="text-xs text-[#9FB3C8]"
                          >
                            Stored Privately (Owner &amp; Supervisor Access Only)
                          </p>
                        ) : (
                          <p className="text-xs text-[#9FB3C8]">
                            Stored Privately In Your Club Database Only - Never Saved To Device.
                            {m.id_images_captured_at && (
                              <span>
                                {' '}Captured {new Date(m.id_images_captured_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                              </span>
                            )}
                          </p>
                        )}

                        <div className="flex flex-wrap gap-2">
                          {hasAnyIdImages && canViewClubIdImages && (
                            <SatinButton
                              type="button"
                              variant="secondary"
                              size="sm"
                              data-testid="profile-view-id-button"
                              disabled={loadingIdImages || uploadingIdImages}
                              onClick={() => {
                                setIdImagesError('');
                                if (showIdImages) {
                                  clearIdImageViewer();
                                } else {
                                  setIdViewPin('');
                                  setIdViewPinError('');
                                  setShowIdViewPin((v) => !v);
                                  setTimeout(() => idViewPinInputRef.current?.focus(), 60);
                                }
                              }}
                              className="flex-1 min-w-[140px]"
                            >
                              {showIdImages ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              {showIdImages ? 'Hide ID Images' : 'View ID Images'}
                            </SatinButton>
                          )}
                          {canCaptureClubIdImages && (
                            <SatinButton
                              type="button"
                              variant="primary"
                              size="sm"
                              data-testid="profile-rescan-id-button"
                              disabled={uploadingIdImages}
                              onClick={handleRequestIdCapture}
                              className="flex-1 min-w-[140px]"
                            >
                              {uploadingIdImages
                                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                : <ScanLine className="w-3.5 h-3.5" />}
                              {uploadingIdImages ? 'Saving ID Images...' : 'Scan / Update ID'}
                            </SatinButton>
                          )}
                        </div>

                        {canViewClubIdImages && showIdViewPin && !showIdImages && (
                          <div
                            data-testid="profile-id-view-pin-prompt"
                            className="p-3 bg-[#040D18] border border-[#445E77] rounded-lg space-y-2.5"
                          >
                            <div className="flex items-center gap-2 text-xs font-medium text-[#F2F7FF]">
                              <Lock className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0" />
                              <span>Enter Owner / Supervisor PIN To View ID</span>
                            </div>
                            <input
                              ref={idViewPinInputRef}
                              type="password"
                              inputMode="numeric"
                              autoComplete="off"
                              maxLength={6}
                              data-testid="profile-id-view-pin-input"
                              value={idViewPin}
                              onChange={(e) => {
                                setIdViewPin(e.target.value.replace(/\D/g, ''));
                                setIdViewPinError('');
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') handleAuthorizeIdView();
                              }}
                              placeholder="Enter PIN"
                              aria-label="Owner Or Supervisor PIN"
                              className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-center text-base font-mono text-[#F2F7FF] tracking-[0.35em] focus:border-[#1054AE] focus:outline-none"
                            />
                            {idViewPinError && (
                              <div role="alert" className="flex items-center gap-1.5 text-xs text-[#EF4444]">
                                <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                                <span>{idViewPinError}</span>
                              </div>
                            )}
                            <div className="flex gap-2">
                              <SatinButton
                                type="button"
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                  setShowIdViewPin(false);
                                  setIdViewPin('');
                                  setIdViewPinError('');
                                }}
                                className="flex-1 text-xs"
                              >
                                Cancel
                              </SatinButton>
                              <SatinButton
                                type="button"
                                variant="primary"
                                size="sm"
                                data-testid="profile-id-view-unlock-button"
                                disabled={idViewPinLoading}
                                onClick={handleAuthorizeIdView}
                                className="flex-1 text-xs"
                              >
                                {idViewPinLoading ? 'Verifying...' : 'Unlock'}
                              </SatinButton>
                            </div>
                          </div>
                        )}

                        {idImagesError && (
                          <div role="alert" className="p-2.5 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg text-xs text-[#EF4444]">
                            {idImagesError}
                          </div>
                        )}

                        {canViewClubIdImages && showIdImages && (
                          <div className="space-y-3 pt-1">
                            <div className="flex items-center justify-between text-[11px] text-[#9FB3C8]">
                              <span data-testid="profile-id-autohide-timer">
                                Auto-Hiding In {idViewSecondsLeft}s
                              </span>
                              <span>Tab Switch Or Blur Blanks Images</span>
                            </div>
                            {loadingIdImages && (
                              <div className="flex items-center gap-2 text-xs text-[#BDD0E2]">
                                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading Club ID Images...
                              </div>
                            )}
                            <div className={idImageSides.front ? 'space-y-1' : 'hidden'}>
                              <p className="text-[11px] font-medium text-[#BDD0E2]">Front Of ID</p>
                              <div className="rounded-lg overflow-hidden bg-black border border-[#445E77] p-1">
                                <canvas ref={frontIdCanvasRef} className="w-full h-auto block rounded" />
                              </div>
                            </div>
                            <div className={idImageSides.back ? 'space-y-1' : 'hidden'}>
                              <p className="text-[11px] font-medium text-[#BDD0E2]">Back Of ID</p>
                              <div className="rounded-lg overflow-hidden bg-black border border-[#445E77] p-1">
                                <canvas ref={backIdCanvasRef} className="w-full h-auto block rounded" />
                              </div>
                            </div>
                            <div className={idImageSides.waiver ? 'space-y-1' : 'hidden'}>
                              <p className="text-[11px] font-medium text-[#BDD0E2]">Signed Club Waiver</p>
                              <div className="rounded-lg overflow-hidden bg-black border border-[#445E77] p-1">
                                <canvas
                                  ref={waiverIdCanvasRef}
                                  data-testid="profile-waiver-canvas"
                                  className="w-full h-auto block rounded"
                                />
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <LinkedPlayerAccountCard
                      member={m}
                      linkedProfile={linkedProfile}
                      venueId={venueId}
                      canManage={hasRole(staffSession, CASHIER_VIEW_ROLES)}
                      isExcluded={isExcluded}
                      requestConfirm={requestConfirm}
                      onUpdated={({ member: updatedMember, linkedProfile: nextProfile, message }) => {
                        if (updatedMember?.id && String(updatedMember.id) !== String(id)) {
                          broadcastChange('members');
                          return;
                        }
                        if (updatedMember) setMember((prev) => ({ ...(prev || {}), ...updatedMember }));
                        setLinkedProfile(nextProfile ?? null);
                        setToast({ type: 'success', text: message });
                        fetchMember({ silent: true });
                        broadcastChange('members');
                      }}
                    />

                    <PlayerAiInsightsCard
                      playerId={m.user_id || m.id}
                      memberId={m.id}
                      venueId={venueId}
                      memberName={memberName || 'Member'}
                      memberPhone={m.phone || ''}
                      lastVisit={m.last_visit || null}
                      totalVisits={m.total_visits || 0}
                      sessions={sessions}
                      onOfferSent={({ message }) => {
                        setToast({ type: 'success', text: message });
                        fetchMember();
                        broadcastChange('members');
                      }}
                    />

                    <MemberPlayRewards
                      key={m.id}
                      venueId={venueId}
                      memberId={m.id}
                      onChanged={() => {
                        fetchMember();
                        setRewardsSyncSeq((n) => n + 1);
                      }}
                    />

                    {m?.user_id && <MemberFreerollHistoryCard playerId={m.user_id} />}

                    <LoyaltyWalletPassCard
                      key={m.id}
                      memberId={m.id}
                      venueId={venueId}
                      memberName={memberName || 'Member'}
                      timeBalanceMinutes={m.time_balance_minutes}
                      rewardsSyncSeq={rewardsSyncSeq}
                      onSynced={({ message }) => {
                        setToast({ type: 'success', text: message });
                        broadcastChange('members');
                      }}
                    />
                  </div>
                )}

                {/* Sessions (member_id filtered) */}
                {tab === 'sessions' && (
                  <div className="space-y-2">
                    {historyErrors.sessions ? (
                      <LoadError message={historyErrors.sessions} onRetry={() => fetchMember()} />
                    ) : sessions.length === 0 ? (
                      <p className="py-6 text-center text-[#BDD0E2]">No Session History</p>
                    ) : (
                      sessions.slice(0, 30).map((s, i) => {
                        const mins = s.duration_minutes ?? s.time_allocated_minutes ?? 0;
                        return (
                          <div key={s.id || i} className="flex items-center justify-between px-4 py-2.5 bg-[#0A1829] border border-[#445E77] rounded-lg">
                            <div>
                              <p className="text-sm text-white">Table {s.table_number ?? '--'}, Seat {s.seat_number ?? '--'}</p>
                              <p className="text-[11px] text-[#BDD0E2]">
                                {s.started_at ? new Date(s.started_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}
                              </p>
                            </div>
                            <div className="text-right">
                              <span className={`text-xs font-bold ${s.status === 'active' ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`}>
                                {formatStatus(s.status)}
                              </span>
                              <p className="text-[11px] text-[#BDD0E2]">{mins}m</p>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {/* Cashier Transactions Tab */}
                {tab === 'transactions' && (
                  <div className="space-y-2">
                    {historyErrors.transactions ? (
                      <LoadError message={historyErrors.transactions} onRetry={() => fetchMember()} />
                    ) : transactions.length === 0 ? (
                      <p className="py-6 text-center text-[#BDD0E2]">No Cashier Transactions Found</p>
                    ) : (
                      transactions.slice(0, 50).map((tx, i) => {
                        const isVoided = Boolean(tx.voided_at) || tx.type === 'void';
                        const isCashOut = tx.type === 'cash_out';
                        return (
                          <div key={tx.id || i} className="flex items-center justify-between px-4 py-3 bg-[#0A1829] border border-[#445E77] rounded-lg">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-semibold text-[#F2F7FF]">
                                  {TX_TYPE_LABELS[tx.type] || formatStatus(tx.type)}
                                </span>
                                {tx.payment_method && (
                                  <span className="text-[10px] px-2 py-0.5 rounded bg-[#132A42] text-[#BDD0E2]">
                                    {formatStatus(tx.payment_method)}
                                  </span>
                                )}
                                {isVoided && (
                                  <span className="text-[10px] px-2 py-0.5 rounded bg-[#EF4444]/20 text-[#EF4444] font-semibold">
                                    Voided
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                                {tx.created_at ? new Date(tx.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}
                                {displayTxNotes(tx.notes) ? ` - ${displayTxNotes(tx.notes)}` : ''}
                              </p>
                            </div>
                            <span className={`text-sm font-bold flex-shrink-0 ${isVoided ? 'line-through text-[#7F97B0]' : isCashOut ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                              ${Number(tx.amount || 0).toFixed(2)}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {/* Comps History Tab */}
                {tab === 'comps' && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Comp History</h3>
                      <SatinButton variant="primary"
                        type="button"
                        onClick={() => router.push(`/commander/comps?member_id=${encodeURIComponent(id)}`)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-white rounded-lg text-xs font-semibold"
                      >
                        <Award className="w-3.5 h-3.5" /> Award Or Redeem Comp
                      </SatinButton>
                    </div>
                    {historyErrors.comps ? (
                      <LoadError message={historyErrors.comps} onRetry={() => fetchMember()} />
                    ) : compHistory.length === 0 ? (
                      <p className="py-6 text-center text-[#BDD0E2]">No Comp History</p>
                    ) : (
                      compHistory.slice(0, 50).map((entry, i) => {
                        const amount = Number(entry.amount || 0);
                        const sign = compLogSign(entry);
                        const isNegative = sign === '-';
                        return (
                          <div key={entry.id || i} className="flex items-center justify-between px-4 py-3 bg-[#0A1829] border border-[#445E77] rounded-lg">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-[#F2F7FF]">
                                {formatStatus(entry.type || 'Award')}
                                {entry.reason ? ` - ${entry.reason}` : ''}
                              </p>
                              <p className="text-[11px] text-[#BDD0E2]">
                                {entry.created_at ? new Date(entry.created_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''}
                              </p>
                            </div>
                            <span className={`text-sm font-bold ${isNegative ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}`}>
                              {sign}${Math.abs(amount).toFixed(2)}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {/* Tournament History */}
                {tab === 'tournaments' && (
                  <div className="space-y-3">
                    <h3 className="text-xs font-bold text-[#BDD0E2] uppercase tracking-wider">Tournament History</h3>
                    {tournamentSummary && (
                      <div className="grid grid-cols-3 gap-2">
                        <StatTile label="Events" value={(tournamentSummary.events_played || 0).toLocaleString()} />
                        <StatTile label="Cashes" value={(tournamentSummary.cashes || 0).toLocaleString()} color="#F2F7FF" />
                        <StatTile label="ITM Rate" value={`${tournamentSummary.itm_rate || 0}%`} color="#F2F7FF" />
                        <StatTile label="Winnings" value={`$${(tournamentSummary.total_winnings || 0).toLocaleString()}`} color="#F2F7FF" />
                        <StatTile
                          label="Net"
                          value={`${(tournamentSummary.net || 0) < 0 ? '-$' : '$'}${Math.abs(tournamentSummary.net || 0).toLocaleString()}`}
                          color={(tournamentSummary.net || 0) < 0 ? '#EF4444' : '#1054AE'}
                        />
                        <StatTile
                          label="Best Finish"
                          value={tournamentSummary.best_finish ? ordinalPlace(tournamentSummary.best_finish) : '--'}
                          color="#F2F7FF"
                        />
                      </div>
                    )}

                    {historyErrors.tournaments ? (
                      <LoadError message={historyErrors.tournaments} onRetry={() => fetchMember()} />
                    ) : tournamentResults.length === 0 ? (
                      <p className="py-6 text-center text-[#BDD0E2]">No Tournament Results</p>
                    ) : (
                      <div className="space-y-2">
                        {tournamentResults.slice(0, 30).map((t, i) => (
                          <div key={t.id || i} className="flex items-center justify-between gap-3 px-4 py-2.5 bg-[#0A1829] border border-[#445E77] rounded-lg">
                            <div className="min-w-0">
                              <p className="text-sm text-white truncate">{t.tournament_name || t.name || 'Tournament'}</p>
                              <p className="text-[11px] text-[#BDD0E2]">
                                {t.date ? new Date(t.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : ''}
                                {t.buyin_amount ? `, $${Number(t.buyin_amount).toLocaleString()} Buy-In` : ''}
                                {t.rebuys > 0 ? `, ${t.rebuys}R` : ''}
                                {t.addon ? ', Add-On' : ''}
                              </p>
                            </div>
                            <div className="text-right flex-shrink-0">
                              {t.finish_position ? (
                                <span className={`text-sm font-bold ${t.finish_position <= 3 ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`}>
                                  {ordinalPlace(t.finish_position)}
                                  {t.field_size ? ` Of ${Number(t.field_size).toLocaleString()}` : ''}
                                </span>
                              ) : (
                                <span className="text-xs text-[#BDD0E2]">{formatStatus(t.status || 'Entered')}</span>
                              )}
                              {t.tournament_total_payout > 0 && (
                                <p className="text-xs text-[#F2F7FF] font-bold"><span>Total Payout</span> ${Number(t.tournament_total_payout).toLocaleString()}</p>
                              )}
                              {t.total_payout > 0 ? (
                                <p className="text-[11px] text-[#BDD0E2]">
                                  <span>Prize</span> ${Number(t.payout).toLocaleString()} · <span>Bounty</span> ${Number(t.bounty_winnings).toLocaleString()}
                                </p>
                              ) : t.payout > 0 && (
                                <p className="text-xs text-[#F2F7FF] font-medium">${Number(t.payout).toLocaleString()}</p>
                              )}
                            </div>
                          </div>
                        ))}
                        {tournamentResults.length > 30 && (
                          <p className="text-[10px] text-[#BDD0E2] text-center pt-1">
                            Showing The 30 Most Recent Of {tournamentResults.length.toLocaleString()} Entries
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Editable Staff Notes */}
                {tab === 'notes' && (
                  <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <label htmlFor="member-staff-notes" className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider flex items-center gap-1.5">
                        <FileText className="w-3.5 h-3.5" /> Staff Notes
                      </label>
                      {m.last_edited_by && (
                        <span className="text-[11px] text-[#9FB3C8]">
                          Last Edited By {m.last_edited_by}
                        </span>
                      )}
                    </div>
                    <textarea
                      id="member-staff-notes"
                      rows={5}
                      value={notesDraft}
                      onChange={(e) => setNotesEdit(e.target.value === (m.notes || '') ? null : e.target.value)}
                      placeholder="Enter Internal Staff Notes About This Member..."
                      className="w-full px-3 py-2.5 bg-[#040D18] border border-[#5A7590] rounded-lg text-sm text-[#F2F7FF] focus:outline-none focus:border-[#1054AE] resize-y"
                    />
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-[#9FB3C8] inline-flex items-center gap-1">
                        <Lock className="w-3 h-3" /> Saving Requires Staff PIN
                      </span>
                      <SatinButton variant="primary"
                        type="button"
                        onClick={requestSaveNotes}
                        disabled={savingNotes || submittingAction || notesDraft === (m.notes || '')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 hover:bg-[#0A4AA8] text-white rounded-lg text-sm font-semibold disabled:opacity-40"
                      >
                        {savingNotes ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save Notes
                      </SatinButton>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Print Member Card Modal (SatinDialog) */}
        {m && (
          <SatinDialog
            id="member-card-preview"
            open={Boolean(showCardModal)}
            onDismiss={() => { setShowCardModal(false); setVerifyScanOpen(false); setVerifyScanStatus(null); }}
            pauseFocusTrap={Boolean(pinModal)}
            label="Member Card"
            sheetClassName="p-6 max-w-sm w-full"
          >
            <div className="flex items-center justify-between mb-2">
              <div>
                <h3 className="text-base font-bold text-[#F2F7FF]">Member Card</h3>
                <p className="text-[11px] text-[#9FB3C8]">
                  Card V{Number(m.card_version) || 1} · {m.card_printed_at ? `Printed ${formatSafeDate(m.card_printed_at)} (${Number(m.card_print_count) || 1}x)` : 'Not Printed Yet'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setShowCardModal(false); setVerifyScanOpen(false); setVerifyScanStatus(null); }}
                className="p-1.5 hover:bg-[#132A42] rounded-lg text-[#BDD0E2]"
                aria-label="Close Card Preview"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {m.earned_tier_label && (
              <div className="mb-3 flex items-center justify-center">
                <span className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1 rounded-full bg-[#1054AE]/25 border border-[#1054AE]/60 text-[#F2F7FF]">
                  <Award className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Earned Venue Rewards</span>
                  <span>· {m.earned_tier_label}</span>
                </span>
              </div>
            )}
            <div className="flex justify-center">
              <MemberCard
                member={{
                  ...m,
                  ...(linkedProfile ? { linked_profile: linkedProfile } : {}),
                  membership_tier: m.membership_tier || formatTier(m.membership_tier),
                }}
                venueName={venueName}
                onPrint={() => handlePrintCard()}
                printFormat={cardPrintPrefs.format}
                cardTheme={cardPrintPrefs.theme}
                includePhoto={includeCr80Photo}
                cardDensity={cardPrintPrefs.density}
                copies={cardPrintPrefs.copies}
              />
            </div>
            {verifyScanOpen && (
              <form onSubmit={handleVerifyStickerScan} className="mt-3 bg-[#040D18] border border-[#445E77] rounded-xl p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-[#F2F7FF] flex items-center gap-1">
                    <ScanLine className="w-3.5 h-3.5 text-[#F2F7FF]" /> Scan Fresh Sticker To Verify
                  </span>
                  {verifyScanStatus === 'ok' && <span className="font-bold text-[#F2F7FF]">Verified Crisp</span>}
                  {verifyScanStatus === 'mismatch' && <span className="font-bold text-[#EF4444]">Mismatch</span>}
                </div>
                <input
                  type="text"
                  value={verifyScanInput}
                  onChange={(e) => setVerifyScanInput(e.target.value)}
                  placeholder="Wave Printed Sticker Under Desk Scanner..."
                  aria-label="Scan Fresh Sticker To Verify"
                  autoFocus
                  className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg px-2.5 py-1.5 text-xs text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                />
              </form>
            )}
            <div className="mt-4 pt-4 border-t border-[#445E77]/60 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#BDD0E2]">Set Once - Card Print Format</span>
                {printerConnected && (
                  <span className="text-[11px] font-semibold text-[#F2F7FF]">
                    Paired: {printerName || 'Thermal Printer'}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <SatinChip
                  selected={cardPrintPrefs.theme === 'light'}
                  onClick={() => updateCardPrintPrefs({ theme: 'light' })}
                >
                  White Sticker
                </SatinChip>
                <SatinChip
                  selected={cardPrintPrefs.theme === 'dark'}
                  onClick={() => updateCardPrintPrefs({ theme: 'dark' })}
                >
                  Black Sticker
                </SatinChip>
                <SatinChip
                  selected={cardPrintPrefs.theme === 'by_tier'}
                  onClick={() => updateCardPrintPrefs({ theme: 'by_tier' })}
                >
                  Auto By Tier
                </SatinChip>
                <SatinChip
                  selected={Number(cardPrintPrefs.copies) !== 2}
                  onClick={() => updateCardPrintPrefs({ copies: 1 })}
                >
                  1 Copy
                </SatinChip>
                <SatinChip
                  selected={Number(cardPrintPrefs.copies) === 2}
                  onClick={() => updateCardPrintPrefs({ copies: 2 })}
                >
                  2 Copies
                </SatinChip>
                <SatinChip
                  selected={cardPrintPrefs.format === '80mm'}
                  onClick={() => updateCardPrintPrefs({ format: '80mm' })}
                >
                  62x48mm Sticker
                </SatinChip>
                <SatinChip
                  selected={cardPrintPrefs.format === 'cr80'}
                  onClick={() => updateCardPrintPrefs({ format: 'cr80' })}
                >
                  CR80 Card
                </SatinChip>
                <SatinChip
                  selected={includeCr80Photo}
                  onClick={toggleCr80Photo}
                  data-testid="cr80-photo-toggle"
                  title="Include Member Photo When Printing CR80 Card"
                  className={cardPrintPrefs.format === '80mm' ? 'opacity-60' : ''}
                >
                  Include Member Photo
                </SatinChip>
                <SatinChip
                  selected={cardPrintPrefs.mode === 'auto'}
                  onClick={() => updateCardPrintPrefs({ mode: 'auto' })}
                >
                  Auto-Print
                </SatinChip>
                {canQueuePrintStation && (
                  <SatinChip
                    selected={cardPrintPrefs.mode === 'print_station'}
                    onClick={() => updateCardPrintPrefs({ mode: 'print_station' })}
                  >
                    Print Station
                  </SatinChip>
                )}
              </div>
              {cardPrintPrefs.format === '80mm' && (
                <p className="text-[11px] text-[#9FB3C8]">
                  Member Photo Prints On CR80 Plastic Cards Only.
                </p>
              )}
              <div className="grid grid-cols-2 gap-2">
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={handleCopyMobilePassLink}
                  className="inline-flex items-center justify-center gap-1.5 text-xs"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  Digital Pass
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={handlePairCardPrinter}
                  className="inline-flex items-center justify-center gap-1.5 text-xs"
                >
                  <Printer className="w-3.5 h-3.5" />
                  {printerConnected ? 'Change Printer' : 'Pair Printer'}
                </SatinButton>
              </div>
              {hasRole(staffSession, CASHIER_VIEW_ROLES) && (
                <SatinButton
                  variant="danger"
                  size="sm"
                  disabled={printingCard || submittingAction}
                  onClick={handleReplaceLostCard}
                  className="w-full inline-flex items-center justify-center gap-1.5 text-xs"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${printingCard ? 'animate-spin' : ''}`} />
                  {printingCard ? 'Printing...' : 'Replace Lost Card (Rotate QR)'}
                </SatinButton>
              )}
            </div>
          </SatinDialog>
        )}

        {/* Unified Touch & Keyboard Staff PIN Verification Modal (Strict 4-Digit PIN) */}
        <StaffPinModal
          open={Boolean(pinModal)}
          onClose={() => setPinModal(null)}
          venueId={venueId}
          title={pinModal?.title || 'Verify Staff PIN'}
          subtitle={pinModal?.subtitle || ''}
          purpose="override"
          pinLength={4}
          requiredRoles={pinModal?.requiredRoles || CASHIER_VIEW_ROLES}
          roleErrorMessage={pinModal?.roleErrorMessage || 'Insufficient Role Permissions'}
          cachePin={false}
          onVerified={async (verifiedStaff) => {
            if (!pinModal?.action) return;
            const canCacheVerified = Boolean(
              pinModal.allowCache
              && (
                String(verifiedStaff?.id || '') === String(staffSession?.id || '')
                || hasRole(staffSession, MANAGER_ROLES)
                || !hasRole(verifiedStaff, MANAGER_ROLES)
              )
            );
            setSubmittingAction(true);
            try {
              await pinModal.action(verifiedStaff);
              if (canCacheVerified) {
                cacheVerifiedStaffPin(venueId, verifiedStaff);
              }
            } catch (err) {
              const status = Number(err?.status || 0);
              const msg = String(err?.message || '');
              if (status === 401 || status === 403 || /override|expired|unauthorized|forbidden/i.test(msg)) {
                clearCachedVerifiedStaffPin(venueId);
              }
              throw err;
            } finally {
              setSubmittingAction(false);
            }
          }}
        />

        <IdCaptureModal
          isOpen={showIdCapture}
          idType={m?.id_type || 'drivers_license'}
          onClose={handleIdCaptureClosed}
          onComplete={handleIdCaptureComplete}
          onUseHardwareScanner={() => openIdScannerEntry({ noCamera: false, cameraAvailable: false })}
          onEnterByHand={() => openIdScannerEntry({ noCamera: false, cameraAvailable: false })}
          onReleaseFaceReader={handleReleaseFaceReader}
        />

        <MemberIdScannerModal
          isOpen={showIdScannerEntry}
          onClose={() => setShowIdScannerEntry(false)}
          onSave={handleSaveIdDetails}
          onCheckCamera={handleCheckIdCamera}
          onUseCamera={() => { setShowIdScannerEntry(false); setShowIdCapture(true); }}
          cameraAvailable={idCameraAvailable}
          openedBecauseNoCamera={idEntryNoCamera}
          currentIdType={m?.id_type || ''}
          hasIdNumberOnFile={Boolean(m?.id_number || m?.id_number_masked || m?.has_id_on_file)}
          memberName={m ? `${m.first_name || ''} ${m.last_name || ''}`.trim() : ''}
          minimumAge={minimumAge}
        />

        <MemberPageIdScan
          venueId={venueId}
          staff={staffSession}
          memberId={m?.id || ''}
          enabled={canCaptureClubIdImages}
          windowOpen={showIdCapture || showIdScannerEntry}
          onNotice={setToast}
        />

        {showLawfulErasure && m && (
          <LawfulErasureModal
            open={showLawfulErasure}
            onClose={() => setShowLawfulErasure(false)}
            venueId={venueId}
            member={m}
            staffRole={staffSession?.role}
            onErased={() => {
              setToast({ type: 'success', text: 'Member PII Lawfully Redacted & Audit Tombstone Signed' });
              fetchMember({ silent: true });
              broadcastChange('members');
            }}
          />
        )}

        <ConfirmDialog />
        <InlineStyle css={`
`} />
      </>

      {/* TOAST */}
      {toast && (
        <div
          role="status"
          style={{
            position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
            padding: '12px 20px', borderRadius: 12,
            background: toast.type === 'success' ? '#1054AE' : '#DC2626',
            color: '#fff', fontSize: 13, fontWeight: 600,
            boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
            display: 'flex', alignItems: 'center', gap: 10,
            maxWidth: 460,
          }}
        >
          <span>{toast.text}</span>
          {toast.receipt && (
            <SatinButton
              variant="secondary"
              size="sm"
              type="button"
              onClick={() => handlePrintTimeSlip(toast.receipt)}
              className="inline-flex items-center gap-1 text-xs flex-shrink-0"
            >
              <Printer className="w-3.5 h-3.5" /> Print Slip
            </SatinButton>
          )}
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss Notification"
            style={{
              background: 'none', border: 'none', color: '#fff',
              cursor: 'pointer', fontSize: 16, lineHeight: 1, padding: 0, marginLeft: 4,
            }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </CommanderLayout>
  );
}

function ordinalPlace(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '--';
  const rem100 = num % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${num}th`;
  const rem10 = num % 10;
  if (rem10 === 1) return `${num}st`;
  if (rem10 === 2) return `${num}nd`;
  if (rem10 === 3) return `${num}rd`;
  return `${num}th`;
}

function StatTile({ label, value, color }) {
  return (
    <CommanderMetricCard
      label={label} value={value} color={color} labelFirst
      className="p-3 text-base"
    />
  );
}

function InfoRow({ label, value }) {
  return (
    <div className="flex items-center justify-between px-4 py-2.5 bg-[#0A1829] border border-[#445E77] rounded-lg">
      <span className="text-sm text-[#BDD0E2]">{label}</span>
      <span className="text-sm font-medium text-white">{value}</span>
    </div>
  );
}
