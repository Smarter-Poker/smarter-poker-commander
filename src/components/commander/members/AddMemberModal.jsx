/**
 * Add Member Modal - Multi-step paid onboarding flow (local override on Satin primitives).
 *
 * ID capture enters the app here, so both fallbacks are registered here.
 * The imports are side effects on purpose: registration must happen before
 * IdCaptureModal tries to read a card. Both engines load lazily on failure:
 *   - PDF417, when the browser has no native barcode decoder (every iPad).
 *   - Card face OCR, when the barcode itself will not scan on a worn card.
 *
 * Step 1: Identification (guided Front & Back scan on camera or M280v2 flatbed,
 *         auto-extracted ID portrait photo, private Club DB front/back images).
 * Step 2: Mandatory Email & Full Phone + Clean Smarter.Poker Player Account Lookup
 *         (Full Name + Birth Month & Year).
 * Step 3: Mandatory Paid Membership Plan selection with live venue pricing
 *         (no "No Plan" option).
 * Step 4: Payment Collection + Employee PIN Verification -> Atomic Enrollment ->
 *         Instant Payment Receipt Print + Auto-Printed Member QR Code Sticker.
 */
import { copyText } from '../../../lib/commander/copyText';
import useClubBranding from '../../../lib/commander/useClubBranding';
import '../../../lib/idscan/registerPdf417Fallback';
import '../../../lib/idscan/registerFaceReader';
import { releaseFaceReader } from '../../../lib/idscan/registerFaceReader';

import { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useRouter } from 'next/router';
import {
  X, Camera, User, CreditCard, MapPin, Phone, Mail, Calendar,
  FileText, Shield, ChevronRight, ChevronLeft, Check, AlertCircle, AlertTriangle, Loader2,
  ScanLine, Keyboard, ShieldCheck, Link2, Search, UserCheck, Usb, Unplug,
  DollarSign, Lock, Printer, QrCode, RefreshCw, Copy, Users, Clock, Trophy, PenTool, Ticket,
} from 'lucide-react';
import { useFormExitGuard, useFormViewport } from '@smarter-poker/commander-shared/hooks/useFormExitGuard';
import IdCaptureModal from '@smarter-poker/commander-shared/components/commander/members/IdCaptureModal';
import { parseAamva, looksLikeAamva, ageOn, isExpired } from '@smarter-poker/commander-shared/lib/idscan/aamva.mjs';
import {
  SUPPORTED_BAUD_RATES,
  DEFAULT_BAUD_RATE,
  isWebSerialSupported,
  normalizeBaudRate,
  diagnoseRawScanPayload,
  getSharedSerialScanner,
} from '@smarter-poker/commander-shared/lib/idscan/serialScanner.mjs';
import {
  isWebUsbSupported,
  getSharedFlatbedScanner,
} from '@smarter-poker/commander-shared/lib/idscan/m280Flatbed.mjs';
import { applyFlatbedAutoTrigger, writeFlatbedAutoTrigger } from '../../../lib/commander/flatbedAutoTrigger';
import { readFlatbedId } from '../../../lib/commander/flatbedIdScan';
import { recordScannerTelemetryEvent, scanClockNow } from '../../../lib/commander/scannerHealthTelemetry';
import {
  encodeWaiverSignatureCanvas,
  isValidIdImagePayload,
} from '@smarter-poker/commander-shared/lib/idscan/ephemeralIdImage.mjs';
import { compareFrontAndBackId, missingIdScanFields } from '@smarter-poker/commander-shared/lib/idscan/crossCheck.mjs';
import { suggestEmailCorrection } from '@smarter-poker/commander-shared/lib/commander/emailTypoCheck.mjs';
import {
  DEFAULT_ID_SECURITY,
  normalizeIdSecurityConfig,
  computeAgeYears,
  isIsoDateInPast,
  normalizeIdNumberToken,
} from '../../../lib/commander/idSecurityConfig';
import { playToneSequence } from '../../../lib/commander/soundEngine';
import { qrImageUrl } from '../../../lib/commander/qrSymbol';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { cageFetch } from '../../../lib/commander/cageFetch';
import { ATTEMPT_UNKNOWN_TEXT } from '../../../lib/commander/moneyAttempt';
import { getStaffData } from '../../../lib/commander/clientAuth';
import { hasRole, PRINT_QUEUE_ROLES } from '../../../lib/commander/roleGuard';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import useDebounce from '../../../hooks/useDebounce';
import {
  pricedMembershipTiers,
  buildThermalReceiptHtml,
  buildCashierThermalPayload,
  autoPrintThermalReceipt,
} from '../cashier/cashierUtils';
import {
  autoPrintEnrollmentDocs,
  autoPrintMemberCard,
  getMemberCardPrintPrefs,
  hydrateMemberCardPrefsFromSettings,
  normalizeCardThemePref,
} from '../../../lib/commander/memberCardPrint';
import { BUY_IN_PAYMENT_METHOD_OPTIONS, CASH_TX_PAYMENT_METHOD_OPTIONS, buyInPaymentMethod } from '../../../lib/commander/paymentMethods';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import DeskDisplayPairControl from './DeskDisplayPairControl';
import QuickRenewPanel from './QuickRenewPanel';
import MemberBundleAddon, { MemberBundleSummary } from './MemberBundleAddon';
import { toBundleAddonRequest, bundleAmountDue } from '../../../lib/commander/memberBundle';
import { buildBundleReceiptTx, buildBundleEntryTicket, printBundleEntryTicket } from '../../../lib/commander/memberBundleReceipts';
import useDeskDisplayLink from '../../../lib/commander/useDeskDisplayLink';
import { makeDeskSessionNonce, counterSignatureToWaiverPayload } from '../../../lib/commander/deskDisplayMirror';
import { prefillSignerMatches, prefillWaiverToDeskPayload, resolveWaiverText } from '../../../lib/commander/prefillWaiver';
import PrefillWaiverStatus from './PrefillWaiverStatus';
import PaperAgreementStep from './PaperAgreementStep';
import { HARDWARE_SCAN_EVENT, isWorldHubProfileScan } from '../../../lib/commander/hardwareWedge';

const SCANNER_BAUD_PREF_KEY = 'commander_id_scanner_baud';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PIN_ENTRY_RE = /^\d{4,6}$/;
const ID_UPLOAD_RETRY_DELAYS_MS = Object.freeze([1500, 4000]);
const MIN_WAIVER_STROKE_PX = 24;

function isDuplicateMemberExpiredOrInactive(existing) {
  if (!existing || typeof existing !== 'object') return false;
  const status = String(existing.membership_status || '').trim().toLowerCase();
  if (status && status !== 'active') return true;
  if (existing.membership_active === false) return true;
  if (existing.membership_expires) {
    const expMs = Date.parse(existing.membership_expires);
    if (Number.isFinite(expMs) && expMs < Date.now()) return true;
  }
  return false;
}

function playFrontCaptureChime() {
  try {
    playToneSequence([
      { freq: 587.33, duration: 0.09, delay: 0, gain: 0.14 },
      { freq: 880, duration: 0.14, delay: 0.08, gain: 0.14 },
    ]);
  } catch { /* ignore audio errors */ }
}

function playBackCaptureChime() {
  try {
    playToneSequence([
      { freq: 659.25, duration: 0.08, delay: 0, gain: 0.14 },
      { freq: 880, duration: 0.08, delay: 0.1, gain: 0.14 },
      { freq: 1046.5, duration: 0.16, delay: 0.2, gain: 0.14 },
    ]);
  } catch { /* ignore audio errors */ }
}

function sanitizeWarningText(raw) {
  return String(raw || '').replace(/[\u2013\u2014]/g, '-').trim();
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readSavedBaudRate() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_BAUD_RATE;
    return normalizeBaudRate(window.localStorage.getItem(SCANNER_BAUD_PREF_KEY), DEFAULT_BAUD_RATE);
  } catch (_err) {
    return DEFAULT_BAUD_RATE;
  }
}

function saveBaudRate(rate) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SCANNER_BAUD_PREF_KEY, String(rate));
    }
  } catch (_err) { /* ignore storage restrictions */ }
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function apiData(json) {
  return isPlainObject(json) && isPlainObject(json.data) ? json.data : {};
}

function extractError(json, fallback) {
  if (!isPlainObject(json)) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (isPlainObject(json.error) && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

function sanitizeDateField(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function isValidEmail(value) {
  const s = String(value || '').trim();
  return EMAIL_RE.test(s);
}

function phoneDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

function isCompletePhone(value) {
  const len = phoneDigits(value).length;
  return len >= 10 && len <= 15;
}

function formatMoney(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '$0.00';
  return `$${num.toFixed(2)}`;
}

function planDurationText(days) {
  const n = Number(days);
  if (n === 1) return 'Single-Day Access Pass';
  if (n === 7) return '7-Day Membership';
  if (n === 30) return '30-Day Membership';
  if (n === 365) return 'Full-Year Membership';
  return Number.isFinite(n) && n > 0 ? `${n}-Day Membership` : 'Paid Membership';
}

function generateOperationUuid() {
  const cryptoObj = typeof window !== 'undefined'
    ? window.crypto
    : (typeof globalThis !== 'undefined' ? globalThis.crypto : null);
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16);
    const v = ch === 'x' ? r : ((r & 0x3) | 0x8);
    return v.toString(16);
  });
}

const AUTHORITATIVE_BARCODE_FIELDS = new Set([
  'first_name',
  'last_name',
  'date_of_birth',
  'id_type',
  'id_number',
  'id_state',
  'id_expiry',
  'address_street',
  'address_city',
  'address_state',
  'address_zip',
]);

const ID_TYPES = [
  { value: 'drivers_license', label: "Driver's License" },
  { value: 'state_id', label: 'State ID' },
  { value: 'passport', label: 'Passport' },
  { value: 'id_card', label: 'Passport Card / Travel ID' },
  { value: 'military_id', label: 'Military ID' },
  { value: 'tribal_id', label: 'Tribal ID' },
];

const US_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA',
  'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT',
  'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
  'PR', 'VI', 'GU', 'AS', 'MP',
  'AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT',
];

const FIELD_DEFAULTS = {
  id_type: 'drivers_license',
};

// A capture is useful only when it contains non-empty identity data, not just images.
function readIdFieldEntries(fields) {
  return fields && typeof fields === 'object'
    ? Object.entries(fields).filter(([key, value]) => AUTHORITATIVE_BARCODE_FIELDS.has(key) && typeof value === 'string' && value.trim().length > 0)
    : [];
}

function profileDisplayName(profile) {
  if (!profile) return 'Smarter.Poker Player';
  return profile.display_full_name || profile.full_name || profile.display_name || profile.username || 'Smarter.Poker Player';
}

function profileBirthSubtitle(profile) {
  if (profile?.birth_month_year) return `Born ${profile.birth_month_year}`;
  return 'Birthdate Not On File';
}

function accountLinkSummaryText(accountLink) {
  if (!accountLink) return 'Invite Created';
  if (accountLink.status === 'linked_existing') {
    if (accountLink.email_sent && accountLink.sms_sent) return 'Existing Account Linked & Notified (Email & SMS)';
    if (accountLink.sms_sent && !accountLink.email_sent) return 'Existing Account Linked & Texted';
    return 'Existing Account Linked & Club Added';
  }
  if (accountLink.email_sent && accountLink.sms_sent) return 'Signup & Profile Photo Link Sent (Email & SMS)';
  if (accountLink.email_sent) return 'Signup & Profile Photo Link Emailed';
  if (accountLink.sms_sent) return 'Signup & Profile Photo Link Texted';
  if (accountLink.status === 'invite_failed') return 'Invite Could Not Be Created';
  return 'Invite Created (Pending Delivery)';
}

function accountLinkSmsNote(accountLink) {
  if (!accountLink || accountLink.sms_sent) return null;
  if (accountLink.sms_suppressed || accountLink.sms_reason === 'sms_suppressed') {
    return 'SMS Skipped: Carrier Refused This Number';
  }
  if (accountLink.sms_opted_out || accountLink.sms_reason === 'sms_opted_out') {
    return 'SMS Skipped: Number Opted Out';
  }
  if (accountLink.sms_reason === 'sms_rate_limited') {
    return 'SMS Skipped: Rate Limit Reached';
  }
  if (accountLink.sms_reason === 'venue_sms_disabled') {
    return 'SMS Skipped: Club SMS Notifications Disabled';
  }
  if (accountLink.sms_reason === 'destination_blocked' || accountLink.sms_reason === 'invalid_phone') {
    return 'SMS Skipped: Unsupported Phone Number';
  }
  if (accountLink.sms_reason === 'missing_phone') {
    return 'SMS Skipped: No Phone Number On File';
  }
  if (accountLink.sms_reason === 'sms_unconfigured') {
    return 'SMS Unavailable On This Server';
  }
  if (accountLink.sms_reason === 'skipped_by_staff') {
    return 'SMS Invite Disabled By Staff';
  }
  if (
    accountLink.sms_reason === 'suppression_check_failed' ||
    accountLink.sms_reason === 'preferences_check_failed' ||
    accountLink.sms_reason === 'rate_limit_unavailable'
  ) {
    return 'SMS Skipped: Safety Check Unavailable';
  }
  if (accountLink.sms_reason === 'invite_token_error') {
    return 'SMS Skipped: Invite Token Unavailable';
  }
  if (accountLink.sms_reason === 'sms_send_failed' || accountLink.sms_reason === 'sms_network_error') {
    return 'SMS Delivery Failed';
  }
  return null;
}

const EMPTY_FORM = {
  first_name: '',
  last_name: '',
  date_of_birth: '',
  id_type: 'drivers_license',
  id_number: '',
  id_state: '',
  id_expiry: '',
  email: '',
  phone: '',
  address_street: '',
  address_city: '',
  address_state: '',
  address_zip: '',
  membership_tier: '',
  notes: '',
  photo_url: '',
};

export default function AddMemberModal({
  isOpen,
  onClose,
  onSubmit,
  onMemberSynced,
  onOpenExistingMember = null,
  onHandoffNavigate = null,
  venueId,
  venueName = 'Club Commander',
  initialIdData = null,
  initialWorldHubProfile = null,
  initialOpenScanner = false,
}) {
  const router = useRouter();
  const { logoUrl: venueReceiptLogo, clubName: venueClubName } = useClubBranding();
  const [step, setStep] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [showCamera, setShowCamera] = useState(false);
  const [showIdCapture, setShowIdCapture] = useState(false);
  const [idSource, setIdSource] = useState(null);
  const [idNotice, setIdNotice] = useState(null);
  const [wedgeOpen, setWedgeOpen] = useState(false);
  const [serialSupported, setSerialSupported] = useState(false);
  const [serialState, setSerialState] = useState({
    status: 'disconnected',
    deviceLabel: '',
    baudRate: DEFAULT_BAUD_RATE,
  });
  const [serialBaudRate, setSerialBaudRate] = useState(DEFAULT_BAUD_RATE);
  const [serialError, setSerialError] = useState('');
  const [serialActivity, setSerialActivity] = useState(null);
  const [showBaudSelect, setShowBaudSelect] = useState(false);
  const [showWedgeInput, setShowWedgeInput] = useState(false);
  const [usbSupported, setUsbSupported] = useState(false);
  const [flatbedState, setFlatbedState] = useState({
    status: 'disconnected',
    deviceLabel: '',
    cameraReady: false,
  });
  const [flatbedDecoding, setFlatbedDecoding] = useState(false);
  const [flatbedHandsFree, setFlatbedHandsFree] = useState(true);
  const flatbedDecodingRef = useRef(false);
  const [flatbedError, setFlatbedError] = useState('');
  const [flatbedSidesScanned, setFlatbedSidesScanned] = useState({ front: false, back: false });
  const flatbedSidesScannedRef = useRef({ front: false, back: false });
  flatbedSidesScannedRef.current = flatbedSidesScanned;
  const flatbedStateRef = useRef(flatbedState);
  flatbedStateRef.current = flatbedState;
  const [pingingSlot, setPingingSlot] = useState(false);
  const [idImagesAttached, setIdImagesAttached] = useState({ front: false, back: false });
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const mountedRef = useRef(true);
  const wedgeRef = useRef(null);
  const wedgeTimerRef = useRef(null);
  const serialRef = useRef(null);
  const flatbedRef = useRef(null);
  const appliedInitialIdRef = useRef(null);
  const appliedInitialHubProfileRef = useRef(null);
  // In-memory only (never persisted to device storage). Cleared on Clear,
  // modal close, unmount, and immediately after a successful private club DB upload.
  const pendingIdImagesRef = useRef(null);
  const pendingWaiverSigRef = useRef(null);
  const frontOcrFieldsRef = useRef(null);
  const backBarcodeFieldsRef = useRef(null);

  // Venue ID security policy & house rules (loaded from pre-check / settings)
  const [idSecurity, setIdSecurity] = useState(DEFAULT_ID_SECURITY);
  const idSecurityRef = useRef(DEFAULT_ID_SECURITY);
  idSecurityRef.current = idSecurity;
  const [houseRules, setHouseRules] = useState('');

  // Step 1: Cross-check, Portrait Quality, Pre-Check, Expired Override & Supervisor Exception
  const [crossCheckResult, setCrossCheckResult] = useState(null);
  const [portraitQuality, setPortraitQuality] = useState(null);
  const [idExceptionOpen, setIdExceptionOpen] = useState(false);
  const [idExceptionReason, setIdExceptionReason] = useState('');
  const [idExceptionPin, setIdExceptionPin] = useState('');
  const [expiredIdOverridePin, setExpiredIdOverridePin] = useState('');
  const [preCheckState, setPreCheckState] = useState({
    loading: false,
    resolvedKey: '',
    excluded: false,
    exclusionReason: '',
    duplicateMember: null,
    error: '',
  });
  const preCheckSeqRef = useRef(0);

  // Step 2: Lobby Pre-Fill Code lookup
  const [prefillCode, setPrefillCode] = useState('');
  const [prefillLoading, setPrefillLoading] = useState(false);
  const prefillLoadingRef = useRef(false);
  const [prefillFeedback, setPrefillFeedback] = useState(null);
  // Waiver the player pre-signed on their phone at /commander/prefill:
  // { status: 'signed'|'stale'|'signer'|'unverified', version, signerName, signedAt, preview }.
  const [prefillWaiver, setPrefillWaiver] = useState(null);

  // Step 3: Digital Club Rules & Membership Waiver Signature Pad (RAM-only)
  const [waiverAccepted, setWaiverAccepted] = useState(false);
  const [paperChosen, setPaperChosen] = useState(false);
  const [waiverHasInk, setWaiverHasInk] = useState(false);
  const [waiverCapturedInMemory, setWaiverCapturedInMemory] = useState(false);
  const waiverCanvasRef = useRef(null);
  const waiverDrawingRef = useRef(false);
  const waiverLastPointRef = useRef(null);
  const waiverStrokeLengthRef = useRef(0);
  const waiverDprRef = useRef(1);

  // Step 4: Digital Pass Link copy feedback
  const [copiedPassLink, setCopiedPassLink] = useState(false);
  const [copyDenied, setCopyDenied] = useState(false);

  const [form, setForm] = useState(EMPTY_FORM);
  const formRef = useRef(EMPTY_FORM);
  formRef.current = form;

  // Step 2: Smarter.Poker Player Account Search
  const [selectedProfile, setSelectedProfile] = useState(null);
  const [profileQuery, setProfileQuery] = useState('');
  const debouncedProfileQuery = useDebounce(profileQuery, 250);
  const [profileResults, setProfileResults] = useState([]);
  const [profileSearching, setProfileSearching] = useState(false);
  const [profileSearchError, setProfileSearchError] = useState('');

  // Step 3: Live Paid Membership Plans (No "No Plan" option)
  const [plans, setPlans] = useState([]);
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansError, setPlansError] = useState('');
  const [selectedPlanId, setSelectedPlanId] = useState('');

  // Step 4: Payment Collection & Employee PIN Confirmation
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [amountCollected, setAmountCollected] = useState('');
  const [bundleAddon, setBundleAddon] = useState(null);
  const [quickRenewMember, setQuickRenewMember] = useState(null);
  const [staffPin, setStaffPin] = useState('');
  const [sendSmsInvite, setSendSmsInvite] = useState(true);
  const [enrollmentComplete, setEnrollmentComplete] = useState(null);
  const [resendingInvite, setResendingInvite] = useState(false);
  const [resendNotice, setResendNotice] = useState(null);
  const [venueCardTheme, setVenueCardTheme] = useState(null);
  const [reprinting, setReprinting] = useState('');
  const [printError, setPrintError] = useState('');
  const [retryingIdUpload, setRetryingIdUpload] = useState(false);
  const [idUploadRetrySuccess, setIdUploadRetrySuccess] = useState(false);
  const [idUploadRetrySuccessText, setIdUploadRetrySuccessText] = useState('ID Images Saved To Club Database.');

  const stepRef = useRef(step);
  stepRef.current = step;
  const enrollmentCompleteRef = useRef(enrollmentComplete);
  enrollmentCompleteRef.current = enrollmentComplete;
  const resendingInviteRef = useRef(false);
  const prevIsOpenRef = useRef(false);

  const saving = useRef(false);
  const requestId = useRef(null);
  const requestFingerprint = useRef(null);
  const waiverCanvasDirtyRef = useRef(false);
  const [preCheckRetryNonce, setPreCheckRetryNonce] = useState(0);

  const selectedPlan = plans.find((p) => String(p.planId) === String(selectedPlanId)) || null;
  // Membership plus the optional bundle add-on (seat time / tournament entry).
  const amountDueTotal = selectedPlan ? bundleAmountDue(selectedPlan.price, bundleAddon) : 0;
  const parsedCollected = Number(amountCollected);
  const collectedValid = Boolean(
    selectedPlan &&
    Number.isFinite(parsedCollected) &&
    parsedCollected >= amountDueTotal &&
    parsedCollected <= 1000000
  );
  const changeDue = selectedPlan && collectedValid && paymentMethod === 'cash'
    ? Math.max(0, Math.round((parsedCollected - amountDueTotal) * 100) / 100)
    : 0;

  const emailReady = isValidEmail(form.email);
  const phoneReady = isCompletePhone(form.phone);
  const emailSuggestion = useMemo(() => suggestEmailCorrection(form.email), [form.email]);

  // Step 1 debounced (350ms) Instant Pre-Check key (hoisted so step1Ready gates in-flight/debounce window)
  const preCheckTriggerKey = useMemo(() => {
    const idNum = normalizeIdNumberToken(form.id_number);
    const fn = form.first_name.trim();
    const ln = form.last_name.trim();
    const dob = form.date_of_birth.trim();
    const ready = idNum.length >= 4 || Boolean(fn && ln && dob);
    if (!ready) return '';
    return JSON.stringify([idNum, form.id_state, fn, ln, dob]);
  }, [form.id_number, form.id_state, form.first_name, form.last_name, form.date_of_birth]);

  const debouncedPreCheckKey = useDebounce(preCheckTriggerKey, 350);
  const preCheckHasCurrentError = Boolean(
    preCheckState.error
    && !preCheckState.loading
    && preCheckTriggerKey === debouncedPreCheckKey
  );
  const preCheckPending = Boolean(preCheckTriggerKey) && !preCheckHasCurrentError && (
    preCheckState.loading
    || preCheckTriggerKey !== debouncedPreCheckKey
    || preCheckState.resolvedKey !== preCheckTriggerKey
  );

  // Step 1 hard compliance gates: age gate, expired-ID override, RG block, Front+Back ID capture
  const isPassport = form.id_type === 'passport';
  const minAgeYears = Number(idSecurity.minimum_age) === 18 ? 18 : 21;
  const minAgeYearsRef = useRef(minAgeYears);
  minAgeYearsRef.current = minAgeYears;
  const computedAgeYears = form.date_of_birth ? computeAgeYears(form.date_of_birth) : null;
  const dobReady = computedAgeYears !== null;
  const isUnderMinimumAge = dobReady && computedAgeYears < minAgeYears;
  const isIdExpired = Boolean(form.id_expiry && isIsoDateInPast(form.id_expiry));
  const expiredOverrideValid = !isIdExpired || PIN_ENTRY_RE.test(expiredIdOverridePin.trim());
  const requireFrontAndBack = idSecurity.require_front_and_back !== false;
  const idExceptionValid = Boolean(
    idExceptionOpen &&
    idExceptionReason.trim().length >= 3 &&
    PIN_ENTRY_RE.test(idExceptionPin.trim())
  );
  const hasRequiredIdImages = isPassport
    ? idImagesAttached.front
    : (idImagesAttached.front && idImagesAttached.back);
  const normalIdCaptureComplete = normalizeIdNumberToken(form.id_number).length >= 4 && hasRequiredIdImages;
  const idCaptureSatisfied = !requireFrontAndBack
    || normalIdCaptureComplete
    || idExceptionValid;
  const step1Ready = Boolean(
    form.first_name.trim() &&
    form.last_name.trim() &&
    dobReady &&
    idCaptureSatisfied &&
    !preCheckPending &&
    !preCheckState.excluded &&
    !preCheckState.error &&
    !isUnderMinimumAge &&
    expiredOverrideValid
  );

  const step2Ready = emailReady && phoneReady;
  const requireWaiver = idSecurity.require_waiver_on_enroll !== false;
  const prefillPresigned = Boolean(
    prefillWaiver && prefillWaiver.status === 'signed' && waiverAccepted && waiverCapturedInMemory,
  );
  // Where this player signs. A signature already made on their phone stands.
  const signOnPaper = requireWaiver && !prefillPresigned
    && (idSecurity.waiver_method === 'paper' || (idSecurity.waiver_method === 'both' && paperChosen));
  const step3Ready = Boolean(
    selectedPlan &&
    selectedPlan.price > 0 &&
    (!requireWaiver || (waiverAccepted && (signOnPaper || waiverHasInk || waiverCapturedInMemory)))
  );
  const step4Ready = Boolean(
    step3Ready &&
    collectedValid &&
    PIN_ENTRY_RE.test(staffPin.trim())
  );

  const dirty = !enrollmentComplete && (
    Boolean(selectedProfile)
    || Boolean(selectedPlanId)
    || Object.keys(EMPTY_FORM).some((key) => form[key] !== EMPTY_FORM[key])
    || idImagesAttached.front
    || idImagesAttached.back
    || waiverHasInk
    || waiverCapturedInMemory
  );
  const canLeave = useFormExitGuard(isOpen && dirty, isOpen && submitting);
  const overlay = useFormViewport(isOpen);

  const clearWaiverSignature = useCallback(() => {
    pendingWaiverSigRef.current = null;
    setPrefillWaiver(null);
    waiverDrawingRef.current = false;
    waiverLastPointRef.current = null;
    waiverStrokeLengthRef.current = 0;
    waiverCanvasDirtyRef.current = false;
    setWaiverHasInk(false);
    setWaiverCapturedInMemory(false);
    const canvas = waiverCanvasRef.current;
    if (canvas) {
      try {
        const ctx = canvas.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      } catch { /* ignore detached canvas */ }
    }
  }, []);

  // A lobby signature is only good for the club's current waiver and for the
  // person who signed it. Names are still being typed or scanned on steps 1 and
  // 2, so the name is compared from step 3 on. Otherwise ask for a new one.
  useEffect(() => {
    if (!prefillWaiver || prefillWaiver.status !== 'signed') return;
    const current = idSecurity.waiver_version || 'v1';
    const versionOk = prefillWaiver.version === current;
    if (versionOk && (step < 3 || prefillSignerMatches(prefillWaiver.signerName, form.first_name, form.last_name))) return;
    pendingWaiverSigRef.current = null;
    setWaiverCapturedInMemory(false);
    setWaiverAccepted(false);
    setPrefillWaiver({ ...prefillWaiver, status: versionOk ? 'signer' : 'stale', currentVersion: current, preview: null });
  }, [idSecurity.waiver_version, prefillWaiver, step, form.first_name, form.last_name]);

  // M6 + H5: Whenever Step 3 mounts its fresh blank canvas, dynamically size the
  // backing store to rect * dpr (uniform aspect ratio, crisp Retina strokes) and
  // reset local stroke tracking so "Signature Ready In Memory (Clear To Re-Sign)"
  // displays accurately while requiring >= 24px of drawn stroke for a new signature.
  useEffect(() => {
    if (step !== 3) return undefined;
    waiverCanvasDirtyRef.current = false;
    waiverDrawingRef.current = false;
    waiverLastPointRef.current = null;
    waiverStrokeLengthRef.current = 0;
    setWaiverHasInk(false);
    if (!requireWaiver) return undefined;

    const syncCanvasSize = () => {
      const canvas = waiverCanvasRef.current;
      if (!canvas || waiverCanvasDirtyRef.current) return;
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(1, rect.width || 480);
      const cssH = Math.max(1, rect.height || 112);
      const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
      waiverDprRef.current = dpr;
      const targetW = Math.max(1, Math.round(cssW * dpr));
      const targetH = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    };
    syncCanvasSize();
    const rafId = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(syncCanvasSize)
      : null;
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
    };
  }, [step, requireWaiver, prefillPresigned, signOnPaper]);

  const clearPendingIdImages = useCallback(() => {
    pendingIdImagesRef.current = null;
    frontOcrFieldsRef.current = null;
    backBarcodeFieldsRef.current = null;
    setCrossCheckResult(null);
    setPortraitQuality(null);
    setIdImagesAttached({ front: false, back: false });
    setFlatbedSidesScanned({ front: false, back: false });
  }, []);

  const loadMembershipPlans = useCallback(async () => {
    if (!venueId) return;
    setPlansLoading(true);
    setPlansError('');
    try {
      const res = await commanderFetch(`/api/commander/membership-plans?venue_id=${encodeURIComponent(venueId)}`);
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        setPlansError(extractError(json, 'Could Not Load Club Membership Plans'));
        setPlans([]);
        return;
      }
      const rawPlans = Array.isArray(apiData(json).plans)
        ? apiData(json).plans
        : (Array.isArray(json?.plans) ? json.plans : []);
      const activeOnly = rawPlans.filter((p) => p && p.is_active !== false);
      const priced = pricedMembershipTiers(activeOnly)
        .filter((t) => t.price > 0 && t.planId)
        .map((t) => {
          const raw = activeOnly.find((p) => String(p.id) === String(t.planId));
          return {
            ...t,
            description: raw?.description || planDurationText(t.duration),
          };
        });
      setPlans(priced);
      if (priced.length === 0) {
        setPlansError('No Active Paid Membership Plans Are Configured For This Club. Configure Plans Under Membership Plans First.');
      }
    } catch (_err) {
      setPlansError('Could Not Reach Membership Plans');
      setPlans([]);
    } finally {
      setPlansLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    if (!isOpen || !venueId) return undefined;
    loadMembershipPlans();
    let active = true;
    commanderFetch('/api/commander/settings')
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((json) => {
        if (!active || !json) return;
        const d = apiData(json);
        if (d && Object.keys(d).length > 0) {
          const synced = hydrateMemberCardPrefsFromSettings(d);
          setVenueCardTheme(synced.theme);
        }
        if (typeof d.house_rules === 'string' && d.house_rules.trim()) {
          setHouseRules(d.house_rules);
        }
      })
      .catch(() => {});

    // Hydrate normalized id_security & house_rules via Step 1 pre-check
    commanderFetch('/api/commander/members/pre-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venue_id: venueId }),
    })
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((json) => {
        if (!active || !json?.success) return;
        const d = apiData(json);
        if (d.id_security) {
          setIdSecurity(normalizeIdSecurityConfig(d.id_security));
        }
        if (typeof d.house_rules === 'string') {
          setHouseRules(d.house_rules);
        }
      })
      .catch(() => {});

    return () => { active = false; };
  }, [isOpen, venueId, loadMembershipPlans]);

  // Step 1 debounced (350ms) Instant Pre-Check: RG exclusion block + returning/expired member shortcut
  useEffect(() => {
    if (!isOpen || !venueId || step !== 1) return undefined;
    if (!debouncedPreCheckKey) {
      preCheckSeqRef.current += 1;
      setPreCheckState({
        loading: false,
        resolvedKey: '',
        excluded: false,
        exclusionReason: '',
        duplicateMember: null,
        error: '',
      });
      return undefined;
    }

    const reqSeq = ++preCheckSeqRef.current;
    const controller = new AbortController();
    let active = true;
    setPreCheckState((prev) => ({ ...prev, loading: true, error: '' }));

    const current = formRef.current || EMPTY_FORM;
    commanderFetch('/api/commander/members/pre-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        venue_id: venueId,
        id_number: current.id_number.trim() || undefined,
        id_state: current.id_state || undefined,
        first_name: current.first_name.trim() || undefined,
        last_name: current.last_name.trim() || undefined,
        date_of_birth: sanitizeDateField(current.date_of_birth) || undefined,
      }),
    })
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!active || reqSeq !== preCheckSeqRef.current) return;
        if (!res.ok || !json?.success) {
          setPreCheckState({
            loading: false,
            resolvedKey: '',
            excluded: false,
            exclusionReason: '',
            duplicateMember: null,
            error: extractError(json, 'Could Not Run Member Pre-Check'),
          });
          return;
        }
        const d = apiData(json);
        if (d.id_security) {
          setIdSecurity(normalizeIdSecurityConfig(d.id_security));
        }
        if (typeof d.house_rules === 'string') {
          setHouseRules(d.house_rules);
        }
        setPreCheckState({
          loading: false,
          resolvedKey: debouncedPreCheckKey,
          excluded: Boolean(d.excluded),
          exclusionReason: typeof d.exclusion_reason === 'string' ? d.exclusion_reason : '',
          duplicateMember: isPlainObject(d.duplicate_member) ? d.duplicate_member : null,
          error: '',
        });
      })
      .catch((err) => {
        if (!active || reqSeq !== preCheckSeqRef.current || err?.name === 'AbortError') return;
        setPreCheckState((prev) => ({
          ...prev,
          loading: false,
          resolvedKey: '',
          error: 'Could Not Reach Member Pre-Check',
        }));
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [isOpen, venueId, step, debouncedPreCheckKey, preCheckRetryNonce]);

  // Keep amountCollected synced to the selected plan price whenever plan changes
  // or when switching away from cash so non-cash never carries leftover cash tender.
  useEffect(() => {
    if (selectedPlan && selectedPlan.price > 0) {
      setAmountCollected(amountDueTotal.toFixed(2));
    }
  }, [selectedPlan, amountDueTotal]);

  useEffect(() => {
    if (paymentMethod !== 'cash' && selectedPlan && selectedPlan.price > 0) {
      setAmountCollected(amountDueTotal.toFixed(2));
    }
  }, [paymentMethod, selectedPlan, amountDueTotal]);

  useEffect(() => {
    if (!isOpen || step !== 2) return undefined;
    const trimmed = debouncedProfileQuery.trim();
    if (trimmed.length < 2) {
      setProfileResults([]);
      setProfileSearchError('');
      setProfileSearching(false);
      return undefined;
    }
    const controller = new AbortController();
    let active = true;
    setProfileSearching(true);
    setProfileSearchError('');
    (async () => {
      try {
        const res = await commanderFetch(
          `/api/commander/members/profiles-search?q=${encodeURIComponent(trimmed)}&venue_id=${encodeURIComponent(venueId || '')}&limit=8`,
          { signal: controller.signal }
        );
        const json = await res.json().catch(() => null);
        if (!active) return;
        if (!res.ok || !json?.success) {
          setProfileSearchError(extractError(json, 'Could Not Search Player Accounts'));
          setProfileResults([]);
        } else {
          const list = Array.isArray(apiData(json).profiles) ? apiData(json).profiles : [];
          setProfileResults(list);
        }
      } catch (err) {
        if (!active || err?.name === 'AbortError') return;
        setProfileSearchError('Could Not Reach Player Account Search');
        setProfileResults([]);
      } finally {
        if (active) setProfileSearching(false);
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [isOpen, step, debouncedProfileQuery, venueId]);

  const updateForm = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setError('');
  };

  const stopCamera = useCallback(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setShowCamera(false);
  }, []);

  const reconnectThermalPrinterLazy = useCallback(async () => {
    try {
      const mod = await import('../../../lib/commander/escposPrinter');
      await mod.tryReconnectThermalPrinter();
    } catch {
      /* ignore reconnect failures when printer is absent */
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingIdImagesRef.current = null;
      pendingWaiverSigRef.current = null;
      frontOcrFieldsRef.current = null;
      backBarcodeFieldsRef.current = null;
      const waiverCanvas = waiverCanvasRef.current;
      if (waiverCanvas) {
        try {
          waiverCanvas.width = 0;
          waiverCanvas.height = 0;
        } catch { /* ignore detached canvas */ }
      }
      stopCamera();
    };
  }, [stopCamera]);

  useEffect(() => {
    if (showCamera && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
    }
  }, [showCamera]);

  const startCamera = useCallback(async () => {
    try {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }
      setShowCamera(true);
    } catch (err) {
      console.warn('Camera error:', err);
      setError('Camera Access Denied. Please Enter Information Manually.');
    }
  }, []);

  const capturePhoto = useCallback(() => {
    if (!videoRef.current) return;
    const canvas = document.createElement('canvas');
    const vw = videoRef.current.videoWidth || 640;
    const vh = videoRef.current.videoHeight || 480;
    const scale = Math.min(1, 640 / Math.max(vw, vh));
    canvas.width = Math.max(1, Math.round(vw * scale));
    canvas.height = Math.max(1, Math.round(vh * scale));
    canvas.getContext('2d').drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    setPortraitQuality(null);
    updateForm('photo_url', dataUrl);
    stopCamera();
  }, [stopCamera]);

  const attachPendingIdImages = useCallback((idImages) => {
    const frontImg = idImages && isValidIdImagePayload(idImages.front) ? idImages.front : null;
    const backImg = idImages && isValidIdImagePayload(idImages.back) ? idImages.back : null;
    if (!frontImg && !backImg) return false;
    const merged = {
      ...(pendingIdImagesRef.current || {}),
      ...(frontImg ? { front: frontImg } : {}),
      ...(backImg ? { back: backImg } : {}),
    };
    pendingIdImagesRef.current = merged;
    setIdImagesAttached({ front: Boolean(merged.front), back: Boolean(merged.back) });
    return true;
  }, []);

  const applyIdFields = useCallback((fields, meta, source, idImages = null, options = {}) => {
    const attachedNow = attachPendingIdImages(idImages);
    const portraitPhotoUrl = typeof options.portraitPhotoUrl === 'string' && options.portraitPhotoUrl.startsWith('data:image/')
      ? options.portraitPhotoUrl
      : null;
    const authoritativeBarcode = Boolean(options.isBarcode);
    // Missing fields recovered from the printed face remain OCR, even when
    // the back barcode supplied other authoritative values.
    const frontSupplementedFields = new Set(Array.isArray(meta?.frontSupplementedFields) ? meta.frontSupplementedFields : []);
    const scannedSide = options.flatbedSide || null;

    if (options.portraitQuality && typeof options.portraitQuality === 'object') {
      setPortraitQuality(options.portraitQuality);
    }

    if (scannedSide === 'front' || scannedSide === 'back') {
      setFlatbedSidesScanned((prev) => ({ ...prev, [scannedSide]: true }));
    }

    // Track Front OCR vs Back Barcode fields for tamper cross-check
    if (options.frontFields && typeof options.frontFields === 'object' && Object.keys(options.frontFields).length > 0) {
      frontOcrFieldsRef.current = options.frontFields;
    } else if ((scannedSide === 'front' || meta?.source === 'face') && fields && Object.keys(fields).length > 0) {
      frontOcrFieldsRef.current = fields;
    }
    if (authoritativeBarcode && fields && Object.keys(fields).length > 0) {
      backBarcodeFieldsRef.current = Object.fromEntries(Object.entries(fields).filter(([key]) => !frontSupplementedFields.has(key)));
    }
    const isPassportResult = fields?.id_type === 'passport' || (meta?.source === 'mrz' && fields?.id_type !== 'id_card' && formRef.current?.id_type === 'passport');
    if (!isPassportResult && frontOcrFieldsRef.current && backBarcodeFieldsRef.current) {
      setCrossCheckResult(compareFrontAndBackId(frontOcrFieldsRef.current, backBarcodeFieldsRef.current));
    }

    const incomingEntries = readIdFieldEntries(fields);

    if (portraitPhotoUrl) {
      setForm((prev) => (prev.photo_url ? prev : { ...prev, photo_url: portraitPhotoUrl }));
    }

    if (!incomingEntries.some(([key]) => key !== 'id_type')) {
      setIdSource(source || null);
      setIdNotice({
        tone: 'warn',
        text: attachedNow
          ? 'ID Images Attached For Club Database Only. Enter Member Details Below.'
          : 'No Details Could Be Read. Enter Them By Hand Below.',
      });
      return;
    }

    const currentForm = formRef.current || EMPTY_FORM;
    setForm((prev) => {
      const next = { ...prev };
      for (const [key, value] of incomingEntries) {
        const current = String(next[key] || '').trim();
        const untouched = !current || current === FIELD_DEFAULTS[key];
        // Upgrade OCR fields with authoritative AAMVA barcode values across all ID fields
        if (untouched || (authoritativeBarcode && AUTHORITATIVE_BARCODE_FIELDS.has(key) && !frontSupplementedFields.has(key))) {
          next[key] = value;
        }
      }
      if (portraitPhotoUrl && !next.photo_url) {
        next.photo_url = portraitPhotoUrl;
      }
      return next;
    });

    let populatedCount = 0;
    let keptCount = 0;
    for (const [key] of incomingEntries) {
      const current = String(currentForm[key] || '').trim();
      const untouched = !current || current === FIELD_DEFAULTS[key];
      if (untouched || (authoritativeBarcode && AUTHORITATIVE_BARCODE_FIELDS.has(key) && !frontSupplementedFields.has(key))) populatedCount += 1;
      else keptCount += 1;
    }
    setIdSource(source);
    setError('');

    const age = ageOn(fields.date_of_birth);
    const expired = isExpired(fields.id_expiry);
    const flags = [];
    if (source === 'camera' && missingIdScanFields(fields).length) {
      flags.push('Some ID Details Could Not Be Read. Check The Card And Fill In The Missing Fields');
    }
    if (expired) flags.push(`This ID Expired On ${fields.id_expiry}`);
    if (age != null && age < minAgeYearsRef.current) flags.push(`Member Is ${age} Years Old`);
    if (meta && meta.truncatedNames && meta.truncatedNames.length) {
      flags.push(`The Card Truncates The ${meta.truncatedNames.join(' And ')} Name`);
    }

    if (populatedCount === 0 && keptCount > 0) {
      setIdNotice({
        tone: flags.length ? 'warn' : 'ok',
        text: flags.length
          ? `ID Scanned - Existing Form Entries Kept. ${flags.join('. ')}.`
          : 'ID Scanned - Existing Form Entries Kept.',
      });
      return;
    }

    setIdNotice({
      tone: flags.length ? 'warn' : 'ok',
      text: flags.length
        ? `Details Filled In. ${flags.join('. ')}.`
        : `Details Filled In From The ID${age != null ? ` - Age ${age}` : ''}.`,
    });
  }, [attachPendingIdImages]);

  const processScannerPayload = useCallback((rawValue, scannerType = 'hid_wedge') => {
    if (!looksLikeAamva(rawValue)) return false;
    const record = parseAamva(rawValue);
    if (!record.ok) {
      recordScannerTelemetryEvent({ success: false, method: 'barcode', scanner_type: scannerType, error_code: 'id_parse_failed' });
      setIdNotice({ tone: 'warn', text: 'That Scan Could Not Be Read As An ID.' });
      return false;
    }
    recordScannerTelemetryEvent({ success: true, method: 'barcode', scanner_type: scannerType });
    const flatbedConnected = flatbedStateRef.current.status === 'connected' || flatbedStateRef.current.status === 'scanning';
    applyIdFields(record.fields, record.meta, 'scanner', null, {
      isBarcode: true,
      ...(flatbedConnected ? { flatbedSide: 'back' } : {}),
    });
    return true;
  }, [applyIdFields]);

  const handleWedgeInput = useCallback((value) => {
    if (wedgeTimerRef.current) {
      clearTimeout(wedgeTimerRef.current);
      wedgeTimerRef.current = null;
    }
    if (!value || value.length < 18) return false;
    wedgeTimerRef.current = setTimeout(() => {
      wedgeTimerRef.current = null;
      const current = wedgeRef.current ? wedgeRef.current.value : value;
      if (!current || !looksLikeAamva(current)) return;
      if (processScannerPayload(current)) {
        if (wedgeRef.current) wedgeRef.current.value = '';
        setWedgeOpen(false);
      }
    }, 180);
    return false;
  }, [processScannerPayload]);

  useEffect(() => {
    if (wedgeOpen && wedgeRef.current) wedgeRef.current.focus();
  }, [wedgeOpen]);

  const resetModalFields = useCallback(() => {
    requestId.current = null;
    requestFingerprint.current = null;
    resendingInviteRef.current = false;
    preCheckSeqRef.current += 1;
    stopCamera();
    clearPendingIdImages();
    clearWaiverSignature();
    if (wedgeTimerRef.current) {
      clearTimeout(wedgeTimerRef.current);
      wedgeTimerRef.current = null;
    }
    setShowIdCapture(false);
    setWedgeOpen(false);
    setIdNotice(null);
    setIdSource(null);
    setSerialError('');
    setIdExceptionOpen(false);
    setIdExceptionReason('');
    setIdExceptionPin('');
    setExpiredIdOverridePin('');
    setPreCheckState({
      loading: false,
      resolvedKey: '',
      excluded: false,
      exclusionReason: '',
      duplicateMember: null,
      error: '',
    });
    setPrefillCode('');
    prefillLoadingRef.current = false;
    setPrefillLoading(false);
    setPrefillFeedback(null);
    setWaiverAccepted(false);
    setCopiedPassLink(false);
    setCopyDenied(false);
    if (wedgeRef.current) wedgeRef.current.value = '';
    setStep(1);
    setForm(EMPTY_FORM);
    setSelectedProfile(null);
    setProfileQuery('');
    setProfileResults([]);
    setProfileSearching(false);
    setProfileSearchError('');
    setSelectedPlanId('');
    setPaymentMethod('cash');
    setAmountCollected('');
    setBundleAddon(null);
    setQuickRenewMember(null);
    setStaffPin('');
    setSendSmsInvite(true);
    setEnrollmentComplete(null);
    setResendingInvite(false);
    setResendNotice(null);
    setReprinting('');
    setPrintError('');
    setRetryingIdUpload(false);
    setIdUploadRetrySuccess(false);
    setIdUploadRetrySuccessText('ID Images Saved To Club Database.');
    setError('');
  }, [stopCamera, clearPendingIdImages, clearWaiverSignature]);

  useEffect(() => {
    const wasOpen = prevIsOpenRef.current;
    prevIsOpenRef.current = isOpen;
    if (!isOpen) {
      appliedInitialIdRef.current = null;
      clearPendingIdImages();
      clearWaiverSignature();
      setStaffPin('');
      setIdExceptionPin('');
      setExpiredIdOverridePin('');
      return;
    }
    if (!wasOpen) {
      resetModalFields();
      appliedInitialIdRef.current = null;
      appliedInitialHubProfileRef.current = null;
    }
    if (initialOpenScanner) setWedgeOpen(true);
    if (initialWorldHubProfile && initialWorldHubProfile.id && appliedInitialHubProfileRef.current !== initialWorldHubProfile) {
      appliedInitialHubProfileRef.current = initialWorldHubProfile;
      setSelectedProfile(initialWorldHubProfile);
      const rawName = String(
        initialWorldHubProfile.display_full_name
        || initialWorldHubProfile.full_name
        || initialWorldHubProfile.display_name
        || ''
      ).trim();
      const parts = rawName ? rawName.split(/\s+/) : [];
      setForm((prev) => ({
        ...prev,
        first_name: prev.first_name || parts[0] || '',
        last_name: prev.last_name || (parts.length >= 2 ? parts.slice(1).join(' ') : ''),
        photo_url: prev.photo_url || initialWorldHubProfile.avatar_url || '',
      }));
    }
    if (initialIdData && initialIdData.fields && appliedInitialIdRef.current !== initialIdData) {
      appliedInitialIdRef.current = initialIdData;
      applyIdFields(
        initialIdData.fields,
        initialIdData.meta || {},
        initialIdData.source || 'scanner',
        initialIdData.idImages || null,
        {
          portraitPhotoUrl: initialIdData.portraitPhotoUrl || null,
          portraitQuality: initialIdData.portraitQuality || null,
          flatbedSide: initialIdData.flatbedSide || null,
          isBarcode: initialIdData.flatbedSide === 'back' || initialIdData.meta?.source === 'mrz',
        },
      );
    }
  }, [isOpen, initialIdData, initialWorldHubProfile, initialOpenScanner, applyIdFields, clearPendingIdImages, clearWaiverSignature, resetModalFields]);

  // Allow scanning a Smarter.Poker World Hub Player Profile QR while AddMemberModal is open
  useEffect(() => {
    if (!isOpen || !venueId) return undefined;
    const onHardwareScan = async (event) => {
      if (event?.defaultPrevented) return;
      const parsed = event?.detail;
      if (!isWorldHubProfileScan(parsed)) return;
      const ref = String(parsed.profileRef || parsed.code || '').trim();
      if (!ref) return;
      event.preventDefault();
      try {
        const res = await commanderFetch(
          `/api/commander/members/profiles-search?q=${encodeURIComponent(ref)}&venue_id=${encodeURIComponent(venueId)}&limit=5`
        );
        const json = await res.json().catch(() => null);
        if (!mountedRef.current || !res.ok || !json?.success) return;
        const list = Array.isArray(apiData(json).profiles) ? apiData(json).profiles : [];
        const lower = ref.toLowerCase();
        const match = list.find((p) => (
          String(p.id || '').toLowerCase() === lower || String(p.username || '').toLowerCase() === lower
        )) || list[0];
        if (!match) return;
        setSelectedProfile(match);
        const rawName = String(match.display_full_name || match.full_name || match.display_name || '').trim();
        const parts = rawName ? rawName.split(/\s+/) : [];
        if (parts.length >= 2) {
          setForm((prev) => ({
            ...prev,
            first_name: prev.first_name || parts[0],
            last_name: prev.last_name || parts.slice(1).join(' '),
            photo_url: prev.photo_url || match.avatar_url || '',
          }));
        }
      } catch {
        /* ignore */
      }
    };
    window.addEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
    return () => window.removeEventListener(HARDWARE_SCAN_EVENT, onHardwareScan);
  }, [isOpen, venueId]);

  useEffect(() => {
    const supported = isWebSerialSupported();
    setSerialSupported(supported);
    const savedBaud = readSavedBaudRate();
    setSerialBaudRate(savedBaud);
    if (!isOpen || !supported) return undefined;

    const scanner = getSharedSerialScanner();
    serialRef.current = scanner;
    const unsubscribe = scanner.subscribe({
      priority: 10,
      onPayload: (payload, diag) => {
        if (!looksLikeAamva(payload)) {
          const info = diag || diagnoseRawScanPayload(payload);
          recordScannerTelemetryEvent({ success: false, method: 'barcode', scanner_type: 'usb_serial', error_code: 'not_an_id' });
          setIdNotice({
            tone: 'warn',
            text: info.suggestion || 'Scanner Data Received But Not Recognized As An ID. Check Baud Rate Or Try Again.',
          });
          return;
        }
        processScannerPayload(payload, 'usb_serial');
      },
      onStatusChange: (next) => {
        setSerialState(next);
        if (next.baudRate) setSerialBaudRate(next.baudRate);
        if (next.status === 'connected') setSerialError('');
      },
      onError: (msg) => {
        setSerialError(msg);
        if (msg) recordScannerTelemetryEvent({ hardware_error: true, method: 'barcode', scanner_type: 'usb_serial', error_code: msg });
      },
      onActivity: (activity) => {
        setSerialActivity(activity);
      },
    });
    scanner.reconnectAuthorized({ baudRate: savedBaud }).catch(() => {});

    return () => {
      if (wedgeTimerRef.current) {
        clearTimeout(wedgeTimerRef.current);
        wedgeTimerRef.current = null;
      }
      unsubscribe();
      serialRef.current = null;
    };
  }, [isOpen, processScannerPayload]);

  const handleScanFlatbed = useCallback(async () => {
    if (enrollmentCompleteRef.current || stepRef.current !== 1) return;
    const flatbed = flatbedRef.current || getSharedFlatbedScanner();
    if (!flatbed || flatbedDecodingRef.current) return;
    flatbedDecodingRef.current = true;
    setFlatbedDecoding(true);
    setFlatbedError('');
    setIdNotice(null);
    const scanStartedAt = scanClockNow();
    const logFlatbed = (ev) => recordScannerTelemetryEvent({
      scanner_type: 'eseek_m280',
      capture_ms: scanClockNow() - scanStartedAt,
      ...ev,
    });
    try {
      const have = flatbedSidesScannedRef.current;
      const frame = await readFlatbedId(flatbed, {
        // Barcode side already read: keep a front the reader cannot make out
        // (laminate or hologram glare) as the ID picture and headshot.
        keepUnreadFront: have.back && !have.front,
      });
      if (frame.reason === 'busy') return;
      if (frame.reason === 'hardware') {
        setFlatbedError(frame.error);
        logFlatbed({ hardware_error: true, error_code: frame.error });
        return;
      }
      if (!frame.ok) {
        logFlatbed({ success: false, method: 'barcode', error_code: 'no_id_detected' });
        setIdNotice({
          tone: 'warn',
          text: 'No ID Detected On Flatbed Glass - Place Front Or Back Of ID Face-Down On The Glass And Click Scan.',
        });
        return;
      }
      const { images, portraitPhotoUrl, portraitQuality: flatbedPortraitQuality, detectedSide, sideKey } = frame;
      if (frame.photoOnly) {
        if (images) attachPendingIdImages(images);
        if (portraitPhotoUrl) {
          setForm((prev) => (prev.photo_url ? prev : { ...prev, photo_url: portraitPhotoUrl }));
        }
        if (flatbedPortraitQuality) setPortraitQuality(flatbedPortraitQuality);
        setFlatbedSidesScanned((prev) => ({ ...prev, front: true }));
        setIdSource('scanner');
        logFlatbed({ success: true, method: 'ocr' });
        playFrontCaptureChime();
        setIdNotice({
          tone: 'ok',
          text: 'Front ID Photo Captured. Using Verified Back Barcode Details.',
        });
        return;
      }

      // Guard against accidentally scanning the exact same side twice without flipping the card.
      if (flatbedSidesScannedRef.current.front && !flatbedSidesScannedRef.current.back && detectedSide === 'front') {
        setIdNotice({
          tone: 'warn',
          text: 'That Looked Like The Front Again - Flip Card Over To Barcode Side',
        });
        return;
      }
      if (flatbedSidesScannedRef.current.back && !flatbedSidesScannedRef.current.front && detectedSide === 'back') {
        setIdNotice({
          tone: 'warn',
          text: 'That Looked Like The Back Again - Flip Card Over To Front Photo Side',
        });
        return;
      }

      logFlatbed({ success: true, method: frame.method });
      if (sideKey === 'front') playFrontCaptureChime();
      else playBackCaptureChime();
      applyIdFields(frame.fields, frame.meta, 'scanner', images, {
        portraitPhotoUrl,
        portraitQuality: flatbedPortraitQuality,
        flatbedSide: sideKey,
        isBarcode: frame.authoritative,
      });
    } finally {
      flatbedDecodingRef.current = false;
      setFlatbedDecoding(false);
    }
  }, [applyIdFields, attachPendingIdImages]);

  useEffect(() => {
    const supported = isWebUsbSupported();
    setUsbSupported(supported);
    if (!isOpen || !supported) return undefined;

    const flatbed = getSharedFlatbedScanner();
    flatbedRef.current = flatbed;
    const unsubscribe = flatbed.subscribe({
      priority: 10,
      onStatusChange: (next) => {
        setFlatbedState(next);
        if (next.status === 'connected' || next.status === 'scanning') setFlatbedError('');
      },
      onError: (msg) => {
        setFlatbedError(msg);
        if (msg) recordScannerTelemetryEvent({ hardware_error: true, method: 'barcode', scanner_type: 'eseek_m280', error_code: msg });
      },
      onCaptureButton: () => {
        if (enrollmentCompleteRef.current || stepRef.current !== 1) return;
        handleScanFlatbed();
      },
      // Hands-free: an ID placed on the glass scans itself (front, then lift-flip-place for back).
      onCardDetected: () => {
        if (enrollmentCompleteRef.current || stepRef.current !== 1) return;
        handleScanFlatbed();
      },
    });
    setFlatbedHandsFree(applyFlatbedAutoTrigger(flatbed));
    flatbed.reconnectAuthorized().catch(() => {});

    return () => {
      unsubscribe();
      flatbedRef.current = null;
    };
  }, [isOpen, handleScanFlatbed]);

  const handleConnectFlatbed = useCallback(async () => {
    setFlatbedError('');
    setIdNotice(null);
    const flatbed = flatbedRef.current || getSharedFlatbedScanner();
    flatbedRef.current = flatbed;
    await flatbed.connect();
  }, []);

  const handleDisconnectFlatbed = useCallback(async () => {
    setFlatbedError('');
    if (!flatbedRef.current) return;
    await flatbedRef.current.disconnect();
  }, []);

  const handleConnectUsbScanner = useCallback(async () => {
    setSerialError('');
    setIdNotice(null);
    if (!serialRef.current) return;
    await serialRef.current.connect({ baudRate: serialBaudRate });
  }, [serialBaudRate]);

  const handlePingSlotScanner = useCallback(async () => {
    if (!serialRef.current || pingingSlot) return;
    setPingingSlot(true);
    setSerialError('');
    try {
      const res = await serialRef.current.pingESeek();
      if (res && res.ok) {
        setIdNotice({
          tone: 'ok',
          text: 'Slot Reader Responded (OK) - Slide ID Through The Narrow Vertical Barcode Slot Or Swipe MagStripe.',
        });
      } else {
        setIdNotice({
          tone: 'warn',
          text: (res && res.error) || 'No Reply From Slot Reader - Check Connection Or Speed Setting.',
        });
      }
    } finally {
      setPingingSlot(false);
    }
  }, [pingingSlot]);

  const handleDisconnectUsbScanner = useCallback(async () => {
    setSerialError('');
    if (!serialRef.current) return;
    await serialRef.current.disconnect();
  }, []);

  const handleBaudRateChange = useCallback(async (nextValue) => {
    const rate = normalizeBaudRate(nextValue, DEFAULT_BAUD_RATE);
    setSerialBaudRate(rate);
    saveBaudRate(rate);
    if (serialRef.current) {
      await serialRef.current.changeBaudRate(rate);
    }
  }, []);

  const handleApplyPrefillCode = useCallback(async () => {
    const clean = prefillCode.trim();
    if (!clean || !venueId || prefillLoadingRef.current) return;
    prefillLoadingRef.current = true;
    setPrefillLoading(true);
    setPrefillFeedback(null);
    try {
      const res = await commanderFetch('/api/commander/members/prefill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: venueId, code: clean }),
      });
      const json = await res.json().catch(() => null);
      if (!mountedRef.current) return;
      if (!res.ok || !json?.success) {
        setPrefillFeedback({
          tone: 'error',
          text: extractError(json, 'Pre-Fill Code Is Invalid Or Expired'),
        });
        return;
      }
      const d = apiData(json);
      setForm((prev) => ({
        ...prev,
        email: d.email ? String(d.email).trim() : prev.email,
        phone: d.phone ? String(d.phone).trim() : prev.phone,
        first_name: (!prev.first_name.trim() && d.first_name) ? String(d.first_name).trim() : prev.first_name,
        last_name: (!prev.last_name.trim() && d.last_name) ? String(d.last_name).trim() : prev.last_name,
      }));
      setPrefillCode('');
      // Pre-signed lobby waiver: carried exactly like a counter-iPad signature
      // (RAM only, uploaded through id-images after enrollment). A signature
      // for an older waiver version is never carried; the desk re-signs.
      const pw = d.waiver && typeof d.waiver === 'object' ? d.waiver : null;
      // The club may have changed its waiver after this dialog loaded its settings.
      const currentWaiverVersion = pw?.current_version || idSecurityRef.current.waiver_version || 'v1';
      if (pw && typeof pw.current_text === 'string') {
        setIdSecurity((prev) => ({ ...prev, waiver_version: currentWaiverVersion, waiver_text: pw.current_text }));
      }
      // Another code is another player: never keep the last player's signature.
      if (prefillWaiver) {
        clearWaiverSignature();
        setWaiverAccepted(false);
      }
      let presignedApplied = false;
      if (pw && idSecurityRef.current.require_waiver_on_enroll !== false && pw.status !== 'not_required') {
        const sig = prefillWaiverToDeskPayload(pw, currentWaiverVersion);
        if (sig && isValidIdImagePayload(sig)) {
          const canvas = waiverCanvasRef.current;
          if (canvas) {
            try { canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height); } catch { /* ignore */ }
          }
          waiverCanvasDirtyRef.current = false;
          waiverDrawingRef.current = false;
          waiverStrokeLengthRef.current = 0;
          pendingWaiverSigRef.current = sig;
          setWaiverHasInk(false);
          setWaiverAccepted(true);
          setWaiverCapturedInMemory(true);
          setPrefillWaiver({
            status: 'signed',
            version: String(pw.version || ''),
            currentVersion: currentWaiverVersion,
            signerName: String(pw.signer_name || ''),
            signedAt: pw.signed_at || null,
            preview: sig.data,
          });
          presignedApplied = true;
        } else {
          setPrefillWaiver({
            status: pw.status === 'stale' ? 'stale' : 'unverified',
            version: String(pw.version || ''),
            currentVersion: currentWaiverVersion,
            signedAt: pw.signed_at || null,
            preview: null,
          });
        }
      }
      setPrefillFeedback({
        tone: 'ok',
        text: presignedApplied
          ? 'Pre-Fill Contact Details And Pre-Signed Waiver Applied'
          : pw && pw.status !== 'not_required'
            ? 'Pre-Fill Contact Details Applied. The Waiver Needs A Fresh Signature.'
            : 'Pre-Fill Contact Details Applied',
      });
    } catch {
      if (mountedRef.current) {
        setPrefillFeedback({ tone: 'error', text: 'Could Not Reach Pre-Fill Lookup' });
      }
    } finally {
      prefillLoadingRef.current = false;
      if (mountedRef.current) setPrefillLoading(false);
    }
  }, [prefillCode, venueId, prefillWaiver, clearWaiverSignature]);

  const getCanvasPoint = (e, canvas) => {
    const rect = canvas.getBoundingClientRect();
    const cssX = e.clientX - rect.left;
    const cssY = e.clientY - rect.top;
    const scaleX = rect.width > 0 ? canvas.width / rect.width : waiverDprRef.current;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : waiverDprRef.current;
    return {
      cssX,
      cssY,
      x: cssX * scaleX,
      y: cssY * scaleY,
    };
  };

  const handleWaiverPointerDown = (e) => {
    const canvas = waiverCanvasRef.current;
    if (!canvas) return;
    e.preventDefault();
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
    const pt = getCanvasPoint(e, canvas);
    waiverLastPointRef.current = pt;
    waiverDrawingRef.current = true;
    waiverCanvasDirtyRef.current = true;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const strokeScale = waiverDprRef.current || 1;
      ctx.strokeStyle = '#040D18';
      ctx.lineWidth = 2.5 * strokeScale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(pt.x, pt.y);
      ctx.lineTo(pt.x + 0.1, pt.y + 0.1);
      ctx.stroke();
    }
    setError('');
  };

  const handleWaiverPointerMove = (e) => {
    if (!waiverDrawingRef.current) return;
    const canvas = waiverCanvasRef.current;
    if (!canvas) return;
    e.preventDefault();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const pt = getCanvasPoint(e, canvas);
    const last = waiverLastPointRef.current || pt;
    const dist = Math.hypot(pt.cssX - last.cssX, pt.cssY - last.cssY);
    if (dist > 0) {
      const strokeScale = waiverDprRef.current || 1;
      ctx.strokeStyle = '#040D18';
      ctx.lineWidth = 2.5 * strokeScale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
      waiverStrokeLengthRef.current += dist;
      if (waiverStrokeLengthRef.current >= MIN_WAIVER_STROKE_PX) {
        setWaiverHasInk(true);
      }
    }
    waiverLastPointRef.current = pt;
  };

  const handleWaiverPointerEnd = (e) => {
    if (!waiverDrawingRef.current) return;
    waiverDrawingRef.current = false;
    waiverLastPointRef.current = null;
    try {
      if (e?.pointerId !== undefined) {
        e.currentTarget?.releasePointerCapture?.(e.pointerId);
      }
    } catch { /* ignore */ }
  };

  const validateStep = (s) => {
    if (s === 1) {
      if (!form.first_name.trim() || !form.last_name.trim()) {
        setError('First And Last Name Are Required');
        return false;
      }
      if (!dobReady) {
        setError('Valid Date Of Birth Is Required');
        return false;
      }
      if (preCheckState.excluded) {
        setError('Player Is Banned Or Self-Excluded - Cannot Enroll');
        return false;
      }
      if (preCheckState.error && !preCheckPending) {
        setError('Member Pre-Check Could Not Be Completed. Retry Before Continuing.');
        return false;
      }
      if (preCheckPending) {
        setError('Checking Member Eligibility...');
        return false;
      }
      if (isUnderMinimumAge) {
        setError(`Player Must Be At Least ${minAgeYears} Years Old To Enroll`);
        return false;
      }
      if (isIdExpired && !expiredOverrideValid) {
        setError('ID Is Expired - Owner Or Supervisor PIN Required To Override');
        return false;
      }
      if (requireFrontAndBack && !idCaptureSatisfied) {
        setError(
          isPassport
            ? 'Passport Number And Front MRZ Photo Scan Are Required (Or Enter Supervisor Exception)'
            : 'ID Number And Both Front And Back ID Scans Are Required (Or Enter Supervisor Exception)',
        );
        return false;
      }
    }
    if (s === 2) {
      if (!isValidEmail(form.email)) {
        setError('Enter A Valid Email Address Before Continuing');
        return false;
      }
      const digitsLen = phoneDigits(form.phone).length;
      if (digitsLen < 10) {
        setError('Enter A Complete 10-Digit Phone Number Before Continuing');
        return false;
      }
      if (digitsLen > 15) {
        setError('Phone Number Must Be 15 Digits Or Fewer');
        return false;
      }
    }
    if (s === 3) {
      if (!selectedPlan || selectedPlan.price <= 0) {
        setError('Select A Membership Plan To Continue');
        return false;
      }
      if (requireWaiver) {
        if (!waiverAccepted) {
          setError(signOnPaper
            ? 'Confirm The Player Signed The Printed Form Before Continuing'
            : 'Member Must Agree To Club Rules & Membership Terms Before Continuing');
          return false;
        }
        if (signOnPaper) return true;
        if (waiverHasInk && (waiverCanvasDirtyRef.current || !pendingWaiverSigRef.current)) {
          const encoded = waiverCanvasRef.current
            ? encodeWaiverSignatureCanvas(waiverCanvasRef.current)
            : null;
          if (!encoded) {
            if (!pendingWaiverSigRef.current) {
              setError('Member Signature Is Required Before Continuing');
              return false;
            }
          } else {
            pendingWaiverSigRef.current = encoded;
            waiverCanvasDirtyRef.current = false;
            setWaiverCapturedInMemory(true);
          }
        } else if (!pendingWaiverSigRef.current) {
          setError('Member Signature Is Required Before Continuing');
          return false;
        }
      }
    }
    return true;
  };

  const nextStep = () => {
    if (validateStep(step)) {
      setStep((prev) => Math.min(prev + 1, 4));
      setError('');
    }
  };

  const prevStep = () => {
    if (step === 3 && waiverHasInk && waiverCanvasDirtyRef.current && waiverCanvasRef.current) {
      const encoded = encodeWaiverSignatureCanvas(waiverCanvasRef.current);
      if (encoded) {
        pendingWaiverSigRef.current = encoded;
        waiverCanvasDirtyRef.current = false;
        setWaiverCapturedInMemory(true);
      }
    }
    setStep((prev) => Math.max(prev - 1, 1));
    setError('');
  };

  const resetAndClose = useCallback(() => {
    resetModalFields();
    onClose();
  }, [resetModalFields, onClose]);

  const handleClose = useCallback(() => {
    if (enrollmentComplete) {
      const completedMember = enrollmentComplete.member;
      resetAndClose();
      onSubmit?.(completedMember);
      return;
    }
    if (!saving.current && canLeave()) resetAndClose();
  }, [enrollmentComplete, canLeave, resetAndClose, onSubmit]);

  const canQueuePrintStation = useCallback(() => {
    try {
      return hasRole(getStaffData(), PRINT_QUEUE_ROLES);
    } catch {
      return false;
    }
  }, []);

  const queueToPrintStation = useCallback(async (receiptObj) => {
    try {
      const res = await commanderFetch('/api/commander/print-jobs', {
        method: 'POST',
        body: JSON.stringify({
          venue_id: venueId,
          job_type: 'custom',
          title: receiptObj?.receipt_kind === 'member_card'
            ? `Member QR Sticker: ${receiptObj.member_name || 'Member'}`
            : `Membership Receipt: ${receiptObj.venue_name || venueName}`,
          receipts: [receiptObj],
          source: 'member_enrollment',
        }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }, [venueId, venueName]);

  const uploadPendingIdImages = useCallback(async (memberId, images, { autoRetry = true } = {}) => {
    const maxAttempts = autoRetry ? (1 + ID_UPLOAD_RETRY_DELAYS_MS.length) : 1;
    let lastError = 'ID Image Upload Failed';

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (attempt > 0) {
        const delayMs = ID_UPLOAD_RETRY_DELAYS_MS[attempt - 1] || 1500;
        await waitMs(delayMs);
        if (!mountedRef.current) {
          return { ok: false, error: lastError };
        }
      }
      try {
        const imgRes = await commanderFetch(
          `/api/commander/members/${encodeURIComponent(memberId)}/id-images`,
          {
            method: 'POST',
            body: JSON.stringify(images),
          },
        );
        const imgJson = await imgRes.json().catch(() => null);
        if (imgRes.ok && imgJson?.success) {
          const imgData = apiData(imgJson);
          const metaSource = isPlainObject(imgData.member) ? imgData.member : imgData;
          const mergedMeta = {};
          if (metaSource.id_front_storage_path !== undefined) {
            mergedMeta.id_front_storage_path = metaSource.id_front_storage_path;
          }
          if (metaSource.id_back_storage_path !== undefined) {
            mergedMeta.id_back_storage_path = metaSource.id_back_storage_path;
          }
          if (metaSource.waiver_signature_storage_path !== undefined) {
            mergedMeta.waiver_signature_storage_path = metaSource.waiver_signature_storage_path;
          }
          if (metaSource.id_images_captured_at !== undefined) {
            mergedMeta.id_images_captured_at = metaSource.id_images_captured_at;
          }
          if (metaSource.has_front !== undefined) {
            mergedMeta.has_id_front = Boolean(metaSource.has_front);
          }
          if (metaSource.has_back !== undefined) {
            mergedMeta.has_id_back = Boolean(metaSource.has_back);
          }
          if (metaSource.has_waiver !== undefined) {
            mergedMeta.has_waiver_signature = Boolean(metaSource.has_waiver);
          }
          if (metaSource.has_front || metaSource.has_back) {
            mergedMeta.has_id_on_file = true;
          }
          pendingIdImagesRef.current = null;
          pendingWaiverSigRef.current = null;
          waiverCanvasDirtyRef.current = false;
          setIdImagesAttached({ front: false, back: false });
          setWaiverCapturedInMemory(false);
          setWaiverHasInk(false);
          return { ok: true, mergedMeta };
        }
        lastError = extractError(imgJson, `ID Image Upload Failed (${imgRes.status})`);
        console.warn('[AddMemberModal] Private ID image upload failed:', lastError);
        // Never auto-retry client 4xx rejections; only retry transient 5xx / network errors.
        if (imgRes.status >= 400 && imgRes.status < 500) {
          return { ok: false, error: lastError };
        }
      } catch (imgErr) {
        lastError = imgErr?.message || 'Network Error';
        console.warn('[AddMemberModal] Private ID image upload error:', lastError);
      }
    }
    return { ok: false, error: lastError };
  }, []);

  const handleSubmit = async () => {
    if (saving.current) return;
    if (!validateStep(1) || !validateStep(2) || !validateStep(3)) return;
    if (!collectedValid) {
      setError(`Amount Collected Must Be At Least ${formatMoney(amountDueTotal)}`);
      return;
    }
    const cleanPin = staffPin.trim();
    if (!PIN_ENTRY_RE.test(cleanPin)) {
      setError('Enter Your 4 To 6 Digit Employee PIN To Confirm Payment Was Accepted');
      return;
    }

    saving.current = true;
    setSubmitting(true);
    setError('');
    setPrintError('');
    setIdUploadRetrySuccess(false);
    setResendNotice(null);

    try {
      const fingerprint = [
        form.first_name.trim().toLowerCase(),
        form.last_name.trim().toLowerCase(),
        form.email.trim().toLowerCase(),
        phoneDigits(form.phone),
        selectedProfile?.id || '',
        selectedPlan.planId,
        paymentMethod,
        cleanPin,
        JSON.stringify(toBundleAddonRequest(bundleAddon)),
      ].join('|');
      if (!requestId.current || requestFingerprint.current !== fingerprint) {
        requestId.current = generateOperationUuid();
        requestFingerprint.current = fingerprint;
      }

      const res = await cageFetch('/api/commander/members/enroll', {
        method: 'POST',
        headers: { 'Idempotency-Key': `membership_${requestId.current}` },
        body: JSON.stringify({
          venue_id: venueId,
          first_name: form.first_name.trim(),
          last_name: form.last_name.trim(),
          date_of_birth: sanitizeDateField(form.date_of_birth),
          id_type: form.id_type,
          id_number: form.id_number.trim() || null,
          id_state: form.id_state || null,
          id_expiry: sanitizeDateField(form.id_expiry),
          email: form.email.trim(),
          phone: form.phone.trim(),
          photo_url: form.photo_url || null,
          address: {
            street: form.address_street.trim(),
            city: form.address_city.trim(),
            state: form.address_state,
            zip: form.address_zip.trim(),
          },
          notes: form.notes.trim() || null,
          ...(selectedProfile?.id ? { user_id: selectedProfile.id } : {}),
          plan_id: selectedPlan.planId,
          payment_method: paymentMethod,
          amount_collected: parsedCollected,
          staff_pin: cleanPin,
          operation_id: requestId.current,
          ...(bundleAddon ? { bundle_addon: toBundleAddonRequest(bundleAddon) } : {}),
          send_sms: sendSmsInvite,
          ...(isIdExpired && expiredOverrideValid ? { expired_id_override_pin: expiredIdOverridePin.trim() } : {}),
          ...(requireFrontAndBack && !normalIdCaptureComplete && idExceptionValid ? {
            id_exception_reason: idExceptionReason.trim(),
            id_exception_pin: idExceptionPin.trim(),
          } : {}),
          ...(requireWaiver ? {
            waiver_accepted: Boolean(waiverAccepted),
            waiver_method: signOnPaper ? 'paper' : 'screen',
            waiver_version: idSecurity.waiver_version || 'v1',
            waiver_signer_name: prefillPresigned
              ? prefillWaiver.signerName
              : `${form.first_name.trim()} ${form.last_name.trim()}`.trim(),
            ...(prefillPresigned ? { waiver_presigned: true } : {}),
          } : {}),
        }),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.success) {
        if (data?.code === 'WAIVER_METHOD_CHANGED' || data?.code === 'WAIVER_VERSION_CHANGED' || data?.code === 'WAIVER_SIGNER_MISMATCH') {
          clearWaiverSignature();
          setWaiverAccepted(false);
          if (data.waiver?.method) setIdSecurity((prev) => ({ ...prev, waiver_method: data.waiver.method }));
          if (data.waiver?.current_version) {
            setIdSecurity((prev) => ({ ...prev, waiver_version: data.waiver.current_version, waiver_text: data.waiver.current_text || '' }));
          }
          setStep(3);
        }
        throw new Error(extractError(data, `Failed To Confirm Payment & Create Member (${res.status})`));
      }

      const payload = apiData(data);
      if (!payload.member || !payload.transaction) {
        throw new Error('Enrollment Returned Incomplete Result');
      }

      let createdMember = payload.member;
      const pendingImages = pendingIdImagesRef.current;
      const pendingWaiver = pendingWaiverSigRef.current;
      const docsPayload = {
        ...(pendingImages?.front ? { front: pendingImages.front } : {}),
        ...(pendingImages?.back ? { back: pendingImages.back } : {}),
        ...(pendingWaiver ? { waiver: pendingWaiver } : {}),
      };
      if ((docsPayload.front || docsPayload.back || docsPayload.waiver) && createdMember.id) {
        const waiverOnlyDocs = !docsPayload.front && !docsPayload.back && Boolean(docsPayload.waiver);
        const uploadRes = await uploadPendingIdImages(createdMember.id, docsPayload, { autoRetry: true });
        if (uploadRes.ok) {
          createdMember = { ...createdMember, ...uploadRes.mergedMeta };
        } else {
          // Retain pendingIdImagesRef / pendingWaiverSigRef in RAM so staff can retry upload from the completion screen.
          createdMember = {
            ...createdMember,
            id_images_upload_warning: waiverOnlyDocs
              ? `Member Created, But Waiver Signature Could Not Be Saved (${uploadRes.error}).`
              : `Member Created, But ID Images Could Not Be Saved (${uploadRes.error}).`,
          };
        }
      }

      // Immediately sync the created member into the directory and broadcast across tabs
      // while keeping MemberDetailPanel closed until staff clicks "Done".
      onMemberSynced?.(createdMember);
      broadcastChange('members');

      // Immediately print Payment Receipt AND auto-print Member QR Code Sticker
      const resolvedVenue = payload.venue_name || venueName || 'Club Commander';
      const expiresDateStr = payload.expires_at
        ? new Date(payload.expires_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        : '';
      const membershipReceiptTx = {
        ...payload.transaction,
        type: 'membership',
        venue_name: resolvedVenue,
        venue_logo_url: venueReceiptLogo,
        player_name: `${createdMember.first_name || ''} ${createdMember.last_name || ''}`.trim() || 'Member',
        staff_name: payload.cashier_name || 'Staff',
        tier: payload.plan_name || selectedPlan.label,
        expires: expiresDateStr,
        amount_collected: payload.amount_collected,
        change_due: payload.change_due,
        notes: `Member #${createdMember.member_number || ''}`,
      };
      // A bundle prints ONE combined receipt for the one payment.
      const receiptTx = payload.bundle
        ? buildBundleReceiptTx(membershipReceiptTx, payload.bundle, {
          planName: payload.plan_name || selectedPlan.label,
          expires: expiresDateStr,
          seatLabel: bundleAddon?.kind === 'seat_time' ? bundleAddon.label : '',
        })
        : membershipReceiptTx;

      const receiptHtml = buildThermalReceiptHtml(receiptTx, { venueName: resolvedVenue });
      const receiptThermal = buildCashierThermalPayload(receiptTx, { venueName: resolvedVenue });
      const eligibleQueueFn = canQueuePrintStation() ? queueToPrintStation : undefined;
      const syncedFromEnroll = hydrateMemberCardPrefsFromSettings(payload);
      const resolvedCardTheme = payload.member_card_theme
        ? normalizeCardThemePref(payload.member_card_theme)
        : (venueCardTheme || syncedFromEnroll.theme || 'light');
      if (payload.member_card_theme) {
        setVenueCardTheme(resolvedCardTheme);
      }

      let printOutcome = { receiptPrinted: false, qrStickerPrinted: false, method: 'none' };
      try {
        await reconnectThermalPrinterLazy();
        printOutcome = await autoPrintEnrollmentDocs({
          receiptHtml,
          receiptThermal,
          member: createdMember,
          venueName: resolvedVenue,
          theme: resolvedCardTheme,
          queueFn: eligibleQueueFn,
        });
        if (printOutcome?.qrStickerPrinted && createdMember?.id) {
          commanderFetch(`/api/commander/members/${encodeURIComponent(createdMember.id)}/card-actions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'record_print',
              copies: printOutcome.copies || syncedFromEnroll.copies || 1,
              theme: resolvedCardTheme,
              format: printOutcome.format || '80mm',
              method: printOutcome.method || 'enroll',
            }),
          }).catch(() => {});
        }
      } catch (printErr) {
        console.warn('[AddMemberModal] Auto-print warning:', printErr?.message || printErr);
      }
      let bundleSummary = payload.bundle || null;
      if (bundleSummary?.kind === 'tournament') {
        const ticket = await printBundleEntryTicket(buildBundleEntryTicket(bundleSummary, {
          playerName: `${createdMember.first_name || ''} ${createdMember.last_name || ''}`.trim(),
          memberNumber: createdMember.member_number,
          venueName: resolvedVenue,
          venueLogoUrl: venueReceiptLogo,
          staffName: payload.cashier_name,
          paymentMethod: payload.payment_method || paymentMethod,
        }));
        bundleSummary = { ...bundleSummary, ticketPrinted: Boolean(ticket?.printed) };
      }

      setStaffPin('');
      setExpiredIdOverridePin('');
      setIdExceptionPin('');
      setEnrollmentComplete({
        member: createdMember,
        receiptTx,
        venueName: resolvedVenue,
        cardTheme: resolvedCardTheme,
        planName: payload.plan_name || selectedPlan.label,
        expiresAt: expiresDateStr,
        amountDue: payload.amount_due ?? selectedPlan.price,
        amountCollected: payload.amount_collected,
        changeDue: payload.change_due,
        paymentMethod: payload.payment_method || paymentMethod,
        cashierName: payload.cashier_name || 'Staff',
        digitalPassUrl: typeof payload.digital_pass_url === 'string' ? payload.digital_pass_url : '',
        accountLink: payload.account_link || null,
        bundle: bundleSummary,
        printOutcome,
      });
    } catch (err) {
      // No answer: it may be recorded. The same press again carries the same ID.
      setError(err?.name === 'TypeError' ? ATTEMPT_UNKNOWN_TEXT : err?.message || 'Failed To Confirm Payment & Create Member');
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  };

  const handleRetryIdImagesUpload = async () => {
    if (!enrollmentComplete?.member?.id || retryingIdUpload) return;
    const pendingImages = pendingIdImagesRef.current;
    const pendingWaiver = pendingWaiverSigRef.current;
    const docsPayload = {
      ...(pendingImages?.front ? { front: pendingImages.front } : {}),
      ...(pendingImages?.back ? { back: pendingImages.back } : {}),
      ...(pendingWaiver ? { waiver: pendingWaiver } : {}),
    };
    if (!docsPayload.front && !docsPayload.back && !docsPayload.waiver) return;
    const waiverOnlyDocs = !docsPayload.front && !docsPayload.back && Boolean(docsPayload.waiver);
    setRetryingIdUpload(true);
    setIdUploadRetrySuccess(false);
    try {
      const uploadRes = await uploadPendingIdImages(enrollmentComplete.member.id, docsPayload, { autoRetry: true });
      if (uploadRes.ok) {
        const updatedMember = {
          ...enrollmentComplete.member,
          ...uploadRes.mergedMeta,
          id_images_upload_warning: null,
        };
        setEnrollmentComplete((prev) => (prev ? { ...prev, member: updatedMember } : prev));
        setIdUploadRetrySuccessText(
          waiverOnlyDocs ? 'Waiver Signature Saved To Club Database.' : 'ID Images Saved To Club Database.',
        );
        setIdUploadRetrySuccess(true);
        onMemberSynced?.(updatedMember);
        broadcastChange('members');
      } else {
        setEnrollmentComplete((prev) => (prev ? {
          ...prev,
          member: {
            ...prev.member,
            id_images_upload_warning: waiverOnlyDocs
              ? `Member Created, But Waiver Signature Could Not Be Saved (${uploadRes.error}).`
              : `Member Created, But ID Images Could Not Be Saved (${uploadRes.error}).`,
          },
        } : prev));
      }
    } finally {
      setRetryingIdUpload(false);
    }
  };

  const handleReprintReceipt = async () => {
    if (!enrollmentComplete || reprinting) return;
    setReprinting('receipt');
    setPrintError('');
    try {
      let printed = false;
      const prefs = getMemberCardPrintPrefs();
      if (prefs.mode === 'print_station' && canQueuePrintStation()) {
        const thermalPayload = buildCashierThermalPayload(enrollmentComplete.receiptTx, {
          venueName: enrollmentComplete.venueName,
          isReprint: true,
        });
        printed = await queueToPrintStation({
          receipt_kind: 'cashier_receipt',
          ...thermalPayload,
          venue_name: enrollmentComplete.venueName,
          timestamp: new Date().toISOString(),
        });
      }
      if (!printed) {
        await reconnectThermalPrinterLazy();
        printed = await autoPrintThermalReceipt(enrollmentComplete.receiptTx, {
          venueName: enrollmentComplete.venueName,
          isReprint: true,
        });
      }
      if (printed) {
        setEnrollmentComplete((prev) => (prev ? {
          ...prev,
          printOutcome: { ...(prev.printOutcome || {}), receiptPrinted: true },
        } : prev));
      } else {
        setPrintError('Could Not Print Payment Receipt. Check Your Printer Connection And Try Again.');
      }
    } catch (err) {
      setPrintError(err?.message || 'Could Not Print Payment Receipt. Check Your Printer Connection And Try Again.');
    } finally {
      setReprinting('');
    }
  };

  const handleReprintQrSticker = async () => {
    if (!enrollmentComplete || reprinting) return;
    setReprinting('qr');
    setPrintError('');
    try {
      const prefs = getMemberCardPrintPrefs();
      await reconnectThermalPrinterLazy();
      const res = await autoPrintMemberCard(enrollmentComplete.member, {
        venueName: enrollmentComplete.venueName,
        theme: enrollmentComplete.cardTheme || venueCardTheme || prefs.theme || 'light',
        density: prefs.density,
        copies: prefs.copies,
        queueFn: canQueuePrintStation() ? queueToPrintStation : undefined,
      });
      if (res?.printed) {
        if (enrollmentComplete.member?.id) {
          commanderFetch(`/api/commander/members/${encodeURIComponent(enrollmentComplete.member.id)}/card-actions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'record_print',
              copies: res.copies || prefs.copies || 1,
              theme: res.theme || enrollmentComplete.cardTheme || prefs.theme || 'light',
              format: res.format || prefs.format || '80mm',
              method: res.method || 'enroll_reprint',
            }),
          }).catch(() => {});
        }
        setEnrollmentComplete((prev) => (prev ? {
          ...prev,
          printOutcome: { ...(prev.printOutcome || {}), qrStickerPrinted: true },
        } : prev));
      } else {
        setPrintError(res?.error || 'Could Not Print Member QR Sticker. Check Your Printer Connection And Try Again.');
      }
    } catch (err) {
      setPrintError(err?.message || 'Could Not Print Member QR Sticker. Check Your Printer Connection And Try Again.');
    } finally {
      setReprinting('');
    }
  };

  const handleResendInvite = async () => {
    const activeMemberId = enrollmentCompleteRef.current?.member?.id;
    if (!activeMemberId || resendingInviteRef.current) return;
    resendingInviteRef.current = true;
    setResendingInvite(true);
    setResendNotice(null);
    try {
      const res = await commanderFetch(
        `/api/commander/members/${encodeURIComponent(activeMemberId)}/resend-invite`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ send_sms: sendSmsInvite }),
        },
      );
      const json = await res.json().catch(() => null);
      if (!mountedRef.current || enrollmentCompleteRef.current?.member?.id !== activeMemberId) {
        return;
      }
      if (!res.ok || !json?.success) {
        setResendNotice({
          tone: 'error',
          text: extractError(json, 'Could Not Resend Smarter.Poker Invite'),
        });
        return;
      }
      const data = apiData(json);
      if (data.mode === 'linked_existing' && data.linked === false) {
        setResendNotice({
          tone: 'error',
          text: extractError(json, 'That Smarter.Poker Account Is Already Linked To Another Member At This Venue'),
        });
        return;
      }
      const nextStatus = data.mode === 'linked_existing'
        ? 'linked_existing'
        : ((data.email_sent || data.sms_sent) ? 'invite_sent' : 'invite_created');
      let mergedMemberForSync = null;
      let nextAccountLinkForSummary = null;
      setEnrollmentComplete((prev) => {
        if (!prev || prev.member?.id !== activeMemberId) return prev;
        const nextAccountLink = {
          ...(prev.accountLink || {}),
          status: nextStatus,
          email_sent: Boolean(data.email_sent),
          reason: data.email_reason || null,
          sms_sent: Boolean(data.sms_sent),
          sms_reason: data.sms_reason || null,
          sms_suppressed: Boolean(data.sms_suppressed),
          sms_opted_out: Boolean(data.sms_opted_out || data.sms_reason === 'sms_opted_out'),
          ...(data.invite_expires_at ? { invite_expires_at: data.invite_expires_at } : {}),
          ...(data.club_connected !== undefined ? { club_connected: Boolean(data.club_connected) } : {}),
        };
        nextAccountLinkForSummary = nextAccountLink;
        const updatedMember = data.member
          ? { ...prev.member, ...data.member }
          : prev.member;
        if (data.member) mergedMemberForSync = updatedMember;
        return {
          ...prev,
          member: updatedMember,
          accountLink: nextAccountLink,
        };
      });
      if (mergedMemberForSync) {
        onMemberSynced?.(mergedMemberForSync);
        broadcastChange('members');
      }
      const notified = Boolean(data.email_sent || data.sms_sent);
      setResendNotice({
        tone: (notified || data.mode === 'linked_existing') ? (notified ? 'ok' : 'warn') : 'error',
        text: data.mode === 'linked_existing'
          ? (notified ? 'Existing Account Linked & Club Added' : 'Existing Account Linked, Notification Delivery Unavailable')
          : notified
            ? accountLinkSummaryText(nextAccountLinkForSummary || { status: nextStatus, email_sent: data.email_sent, sms_sent: data.sms_sent })
            : 'Invite Token Refreshed, Delivery Unavailable Right Now.',
      });
    } catch {
      if (mountedRef.current && enrollmentCompleteRef.current?.member?.id === activeMemberId) {
        setResendNotice({
          tone: 'error',
          text: 'Network Error While Resending Smarter.Poker Invite',
        });
      }
    } finally {
      resendingInviteRef.current = false;
      if (mountedRef.current) setResendingInvite(false);
    }
  };

  const idImagesStatus = idImagesAttached.front && idImagesAttached.back
    ? 'Front & Back'
    : idImagesAttached.front
      ? 'Front Only'
      : 'Back Only';

  const needBackScan = !isPassport && flatbedSidesScanned.front && !flatbedSidesScanned.back;
  const needFrontScan = flatbedSidesScanned.back && !flatbedSidesScanned.front;
  const flatbedPrimaryButtonLabel = flatbedState.status === 'scanning'
    ? 'Scanning Flatbed...'
    : flatbedDecoding
      ? 'Reading ID...'
      : needBackScan
        ? 'Scan Back Of ID'
        : needFrontScan
          ? 'Scan Front Of ID'
          : 'Scan ID On Flatbed';

  const handleHandoffNavigation = useCallback((url) => {
    const wasDirty = dirty;
    resetAndClose();
    if (typeof onHandoffNavigate === 'function') {
      onHandoffNavigate(url);
      return;
    }
    if (router && typeof router.push === 'function') {
      if (wasDirty) {
        setTimeout(() => {
          router.push(url).catch(() => {});
        }, 0);
      } else {
        router.push(url).catch(() => {});
      }
    }
  }, [dirty, resetAndClose, onHandoffNavigate, router]);

  const handleCopyDigitalPassLink = useCallback(async () => {
    const url = enrollmentComplete?.digitalPassUrl;
    if (!url) return;
    const copied = await copyText(url);
    if (!mountedRef.current) return;
    setCopyDenied(!copied);
    setCopiedPassLink(copied);
    if (copied) setTimeout(() => {
      if (mountedRef.current) setCopiedPassLink(false);
    }, 2500);
  }, [enrollmentComplete?.digitalPassUrl]);

  const digitalPassQrDataUrl = useMemo(() => {
    const url = enrollmentComplete?.digitalPassUrl;
    if (!url) return '';
    try {
      return qrImageUrl(url, { quietZone: 2 });
    } catch {
      return '';
    }
  }, [enrollmentComplete?.digitalPassUrl]);

  // ── Counter Screen (customer-facing iPad paired to this desk) ──────────
  // Mirrors only the player's own name, contact, plan, waiver and finished
  // card to the paired iPad; the signature and selfie come back into the
  // same waiver/photo state the desk pad and camera use. With no iPad paired
  // nothing here changes Add Member.
  const [deskSessionNonce, setDeskSessionNonce] = useState(null);
  const [deskSelfieRequested, setDeskSelfieRequested] = useState(false);
  const [deskFeedback, setDeskFeedback] = useState({});
  const deskWaiverVersionRef = useRef('v1');
  deskWaiverVersionRef.current = idSecurity.waiver_version || 'v1';
  useEffect(() => {
    if (!isOpen) return;
    setDeskSessionNonce(makeDeskSessionNonce());
    setDeskSelfieRequested(false);
    setDeskFeedback({});
  }, [isOpen]);
  useEffect(() => {
    setDeskFeedback((prev) => (prev.detailsConfirmed ? { ...prev, detailsConfirmed: false } : prev));
  }, [form.first_name, form.last_name, form.email, form.phone]);
  const handleDeskResponse = useCallback((r) => {
    if (r.type === 'details_confirmed') {
      setDeskFeedback((prev) => ({ ...prev, detailsConfirmed: true, flagged: null }));
    } else if (r.type === 'details_flagged') {
      setDeskFeedback((prev) => ({ ...prev, detailsConfirmed: false, flagged: { fields: r.flagged_fields, note: r.correction_note } }));
    } else if (r.type === 'waiver_signed') {
      const sig = counterSignatureToWaiverPayload(r, deskWaiverVersionRef.current);
      if (!sig || !isValidIdImagePayload(sig)) return;
      // The counter signature is the member's signature: it replaces the desk pad's.
      const canvas = waiverCanvasRef.current;
      if (canvas) {
        try { canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height); } catch { /* ignore */ }
      }
      waiverCanvasDirtyRef.current = false;
      waiverDrawingRef.current = false;
      waiverStrokeLengthRef.current = 0;
      pendingWaiverSigRef.current = sig;
      setPrefillWaiver(null);
      setWaiverHasInk(false);
      setWaiverAccepted(true);
      setWaiverCapturedInMemory(true);
      setError('');
      setDeskFeedback((prev) => ({ ...prev, waiverSigned: true }));
    } else if (r.type === 'selfie_captured') {
      setPortraitQuality(null);
      setForm((prev) => ({ ...prev, photo_url: r.selfie_photo }));
      setDeskSelfieRequested(false);
      setDeskFeedback((prev) => ({ ...prev, selfieReceived: true }));
    } else if (r.type === 'selfie_skipped') {
      setDeskSelfieRequested(false);
    }
  }, []);
  const deskVenueId = useMemo(() => Number(venueId || getStaffData()?.venue_id) || null, [venueId]);
  const deskLink = useDeskDisplayLink({
    enabled: isOpen,
    venueId: deskVenueId,
    sessionNonce: deskSessionNonce,
    onResponse: handleDeskResponse,
  });
  const deskWaiverText = resolveWaiverText(idSecurity, houseRules);
  const deskSnapshot = useMemo(() => {
    const base = {
      venue_name: venueClubName || '',
      club_logo_url: venueReceiptLogo || null,
      session_nonce: deskSessionNonce,
    };
    if (enrollmentComplete) {
      return {
        ...base,
        mode: 'complete',
        first_name: enrollmentComplete.member?.first_name || '',
        last_name: enrollmentComplete.member?.last_name || '',
        plan_name: enrollmentComplete.planName || '',
        member_number: enrollmentComplete.member?.member_number || null,
        digital_pass_url: enrollmentComplete.digitalPassUrl || null,
      };
    }
    if (step === 1 && !deskSelfieRequested) return { ...base, mode: 'idle' };
    let mode = 'review';
    if (deskSelfieRequested) mode = 'selfie';
    else if (step === 2) mode = 'details';
    else if (step === 3 && requireWaiver && !signOnPaper) mode = 'waiver';
    return {
      ...base,
      mode,
      first_name: form.first_name,
      last_name: form.last_name,
      email: form.email,
      phone: form.phone,
      plan_name: selectedPlan?.label || '',
      plan_price: selectedPlan ? selectedPlan.price : null,
      total_due: selectedPlan ? amountDueTotal : null,
      require_waiver: requireWaiver,
      waiver_version: idSecurity.waiver_version || 'v1',
      waiver_text: deskWaiverText,
      waiver_signed: Boolean(waiverCapturedInMemory || waiverHasInk),
      selfie_photo_saved: Boolean(form.photo_url),
    };
  }, [
    venueClubName, venueReceiptLogo, deskSessionNonce, enrollmentComplete, step, deskSelfieRequested,
    form.first_name, form.last_name, form.email, form.phone, form.photo_url, selectedPlan, requireWaiver, signOnPaper,
    idSecurity.waiver_version, deskWaiverText, waiverCapturedInMemory, waiverHasInk, amountDueTotal,
  ]);
  const deskPublish = deskLink.publish;
  useEffect(() => {
    if (isOpen && deskLink.paired) deskPublish(deskSnapshot);
  }, [isOpen, deskLink.paired, deskPublish, deskSnapshot]);

  const nextDisabled = (step === 1 && !step1Ready)
    || (step === 2 && !step2Ready)
    || (step === 3 && !step3Ready);

  if (!isOpen) return null;

  return (
    <div ref={overlay} className="fixed inset-0 z-50">
      <SatinDialog
        id="add-member-modal"
        open={isOpen}
        onDismiss={handleClose}
        disableEscape={showIdCapture}
        pauseFocusTrap={showIdCapture}
        label="New Club Member"
        className="!absolute !inset-0 !z-0 !p-2"
        sheetClassName="!max-w-lg !p-0 !max-h-full overflow-y-auto"
      >
        {/* Header */}
        <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] p-4 flex items-center justify-between z-10">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-full flex items-center justify-center">
              {enrollmentComplete
                ? <Check className="w-5 h-5 text-[#F2F7FF]" />
                : <User className="w-5 h-5 text-[#F2F7FF]" />}
            </div>
            <div>
              <h2 className="text-lg font-bold text-[#F2F7FF]">
                {enrollmentComplete ? 'Member Account Created' : 'New Club Member'}
              </h2>
              <p className="text-xs text-[#BDD0E2]">
                {enrollmentComplete
                  ? `${enrollmentComplete.member.member_number || 'Active Member'} - ${(enrollmentComplete.printOutcome?.receiptPrinted || enrollmentComplete.printOutcome?.qrStickerPrinted) ? 'Paid & Printed' : 'Member Enrolled'}`
                  : `Step ${step} Of 4`}
              </p>
            </div>
          </div>
          <SatinButton
            variant="ghost"
            size="sm"
            aria-label="Close Add Member"
            disabled={submitting}
            onClick={handleClose}
            className="min-h-[44px] min-w-[44px] p-2"
          >
            <X className="w-5 h-5 text-[#BDD0E2]" />
          </SatinButton>
        </div>

        <DeskDisplayPairControl
          link={deskLink}
          feedback={{ ...deskFeedback, waiverSigned: Boolean(deskFeedback.waiverSigned && waiverCapturedInMemory) }}
          canRequestSelfie={!enrollmentComplete}
          selfieRequested={deskSelfieRequested}
          onRequestSelfie={() => setDeskSelfieRequested(true)}
          onCancelSelfie={() => setDeskSelfieRequested(false)}
        />

        {/* Enrollment Complete Confirmation View */}
        {enrollmentComplete ? (
          <>
            <div className="p-4 space-y-4" data-testid="enrollment-complete-panel">
              <SatinPanel depth="inset" className="p-4 space-y-3 text-center">
                {(enrollmentComplete.member.effective_photo_url || enrollmentComplete.member.photo_url) && (
                  <img
                    src={enrollmentComplete.member.effective_photo_url || enrollmentComplete.member.photo_url}
                    alt="Member"
                    className="w-20 h-20 object-cover rounded-full mx-auto border-2 border-[#1054AE]"
                  />
                )}
                <div>
                  <h3 className="text-xl font-bold text-[#F2F7FF]">
                    {enrollmentComplete.member.first_name} {enrollmentComplete.member.last_name}
                  </h3>
                  <p className="text-sm font-mono text-[#BDD0E2] mt-0.5">
                    {enrollmentComplete.member.member_number}
                  </p>
                </div>
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#0C55C0]/20 border border-[#1054AE]/50 text-xs font-semibold text-[#F2F7FF]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{enrollmentComplete.planName} Active</span>
                  {enrollmentComplete.expiresAt && <span>· Expires {enrollmentComplete.expiresAt}</span>}
                </div>
              </SatinPanel>

              <SatinPanel depth="inset" className="p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between text-[#F2F7FF]">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <Printer className="w-4 h-4 text-[#F2F7FF]" />
                    Payment Receipt
                  </span>
                  <span className="text-[#BDD0E2]">
                    {enrollmentComplete.printOutcome?.receiptPrinted ? 'Sent To Printer' : 'Ready To Print'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[#BDD0E2]">
                  <span>Amount Paid ({(enrollmentComplete.paymentMethod || paymentMethod).toUpperCase()})</span>
                  <span className="font-semibold text-[#F2F7FF]">{formatMoney(enrollmentComplete.amountDue)}</span>
                </div>
                {enrollmentComplete.changeDue > 0 && (
                  <div className="flex items-center justify-between text-[#BDD0E2]">
                    <span>Change Due</span>
                    <span className="font-semibold text-[#F2F7FF]">{formatMoney(enrollmentComplete.changeDue)}</span>
                  </div>
                )}
                <div className="flex items-center justify-between text-[#BDD0E2]">
                  <span>Confirmed By</span>
                  <span className="text-[#F2F7FF]">{enrollmentComplete.cashierName}</span>
                </div>
                <MemberBundleSummary bundle={enrollmentComplete.bundle} />
              </SatinPanel>

              <SatinPanel depth="inset" className="p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between text-[#F2F7FF]">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <QrCode className="w-4 h-4 text-[#F2F7FF]" />
                    Member QR Code Sticker
                  </span>
                  <span className="text-[#BDD0E2]">
                    {enrollmentComplete.printOutcome?.qrStickerPrinted ? 'Auto-Printed' : 'Ready To Print'}
                  </span>
                </div>
                <div className="space-y-1.5 pt-1 border-t border-[#445E77]/50">
                  <div className="flex items-center justify-between gap-2 text-[#F2F7FF]">
                    <span className="flex items-center gap-1.5 font-semibold">
                      <Link2 className="w-4 h-4 text-[#F2F7FF]" />
                      Smarter.Poker Account
                    </span>
                    <span className="text-[#BDD0E2] text-right">
                      {accountLinkSummaryText(enrollmentComplete.accountLink)}
                    </span>
                  </div>
                  {accountLinkSmsNote(enrollmentComplete.accountLink) && (
                    <p className="text-[11px] text-[#9FB3C8] text-right">
                      {accountLinkSmsNote(enrollmentComplete.accountLink)}
                    </p>
                  )}
                  {enrollmentComplete.accountLink?.status !== 'linked_existing' && !enrollmentComplete.member?.user_id && (
                    <div className="pt-1 space-y-2">
                      {Boolean(enrollmentComplete.member?.phone && String(enrollmentComplete.member.phone).trim()) && (
                        <label className="inline-flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={sendSmsInvite}
                            onChange={(e) => setSendSmsInvite(e.target.checked)}
                            data-testid="completion-resend-sms-toggle"
                            className="w-4 h-4 rounded border-[#5A7590] bg-[#132A42] accent-[#1054AE]"
                          />
                          <span>Also Text Link To Phone</span>
                        </label>
                      )}
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        disabled={resendingInvite}
                        onClick={handleResendInvite}
                        data-testid="resend-invite-button"
                        className="w-full min-h-[44px] sm:min-h-[38px] justify-center text-xs"
                      >
                        {resendingInvite ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                        {resendingInvite ? 'Sending Invite...' : 'Resend Smarter.Poker Invite'}
                      </SatinButton>
                    </div>
                  )}
                  {resendNotice && (
                    <p
                      role={resendNotice.tone === 'error' ? 'alert' : 'status'}
                      className={`text-[11px] text-right ${resendNotice.tone === 'error' ? 'text-[#FCA5A5]' : 'text-[#BDD0E2]'}`}
                    >
                      {resendNotice.text}
                    </p>
                  )}
                </div>
              </SatinPanel>

              {enrollmentComplete.member.id_images_upload_warning && (
                <div role="alert" className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg space-y-2 text-xs text-[#FCA5A5]">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <span>{enrollmentComplete.member.id_images_upload_warning}</span>
                  </div>
                  {(idImagesAttached.front || idImagesAttached.back || waiverCapturedInMemory) && (() => {
                    const pendingWaiverOnly = !idImagesAttached.front && !idImagesAttached.back && waiverCapturedInMemory;
                    return (
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        disabled={retryingIdUpload}
                        onClick={handleRetryIdImagesUpload}
                        data-testid="retry-id-image-upload-button"
                        className="w-full min-h-[44px] sm:min-h-[40px] justify-center text-xs"
                      >
                        {retryingIdUpload ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                        {retryingIdUpload
                          ? (pendingWaiverOnly ? 'Retrying Waiver Upload...' : 'Retrying ID Image Upload...')
                          : (pendingWaiverOnly ? 'Retry Waiver Upload' : 'Retry ID Image Upload')}
                      </SatinButton>
                    );
                  })()}
                </div>
              )}

              {idUploadRetrySuccess && (
                <div role="status" className="p-2.5 bg-[#0C55C0]/15 border border-[#1054AE]/50 rounded-lg flex items-center gap-2 text-xs text-[#F2F7FF]">
                  <ShieldCheck className="w-4 h-4 flex-shrink-0" />
                  <span>{idUploadRetrySuccessText}</span>
                </div>
              )}

              {printError && (
                <div role="alert" className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg flex items-center gap-2 text-xs text-[#FCA5A5]">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{printError}</span>
                </div>
              )}

              {enrollmentComplete.digitalPassUrl && digitalPassQrDataUrl && (
                <SatinPanel depth="inset" className="p-3.5 space-y-2.5 text-center" data-testid="enrollment-digital-pass-qr">
                  <p className="text-xs font-semibold text-[#F2F7FF]">
                    Player: Scan To Save Digital Member Card On Phone
                  </p>
                  <div className="w-36 h-36 bg-white rounded-xl p-2 mx-auto border border-[#445E77] flex items-center justify-center">
                    <img
                      src={digitalPassQrDataUrl}
                      alt="Digital Member Pass QR"
                      className="w-full h-full block"
                      style={{ imageRendering: 'pixelated' }}
                    />
                  </div>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={handleCopyDigitalPassLink}
                    data-testid="copy-digital-pass-link-button"
                    className="min-h-[44px] sm:min-h-[38px] px-4 text-xs mx-auto"
                  >
                    {copiedPassLink ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedPassLink ? 'Digital Pass Link Copied' : 'Copy Digital Pass Link'}
                  </SatinButton>
                  {copyDenied && <p role="alert" className="text-sm break-all select-text">
                    Copy Blocked. Select The Link Below.<br />{enrollmentComplete.digitalPassUrl}
                  </p>}
                </SatinPanel>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <SatinButton
                  variant="secondary"
                  disabled={Boolean(reprinting)}
                  onClick={handleReprintReceipt}
                  className="min-h-[44px] justify-center text-xs"
                >
                  {reprinting === 'receipt' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
                  Reprint Receipt
                </SatinButton>
                <SatinButton
                  variant="secondary"
                  disabled={Boolean(reprinting)}
                  onClick={handleReprintQrSticker}
                  className="min-h-[44px] justify-center text-xs"
                >
                  {reprinting === 'qr' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <QrCode className="w-3.5 h-3.5" />}
                  Reprint QR Sticker
                </SatinButton>
              </div>

              {enrollmentComplete.member?.id && (
                <div className="space-y-2 pt-1" data-testid="enrollment-handoff-actions">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9FB3C8]">
                    Next Desk Actions
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      data-testid="handoff-waitlist-button"
                      onClick={() => {
                        // The desk loads the member (name and phone) by id; no name in the address.
                        const memberId = encodeURIComponent(enrollmentComplete.member.id);
                        handleHandoffNavigation(`/commander/waitlist/desk?addMember=${memberId}`);
                      }}
                      className="min-h-[44px] justify-center text-xs"
                    >
                      <Users className="w-3.5 h-3.5" /> Add To Cash Waitlist
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      data-testid="handoff-buy-time-button"
                      onClick={() => {
                        const memberId = encodeURIComponent(enrollmentComplete.member.id);
                        handleHandoffNavigation(`/commander/cashier?action=addtime&member_id=${memberId}`);
                      }}
                      className="min-h-[44px] justify-center text-xs"
                    >
                      <Clock className="w-3.5 h-3.5" /> Buy Table Time
                    </SatinButton>
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      data-testid="handoff-tournament-button"
                      onClick={() => {
                        const memberId = encodeURIComponent(enrollmentComplete.member.id);
                        handleHandoffNavigation(`/commander/cashier?action=register_tournament&member_id=${memberId}`);
                      }}
                      className="min-h-[44px] justify-center text-xs"
                    >
                      <Trophy className="w-3.5 h-3.5" /> Register For Tournament
                    </SatinButton>
                  </div>
                </div>
              )}
            </div>

            <div className="sticky bottom-0 bg-[#0A1829] border-t border-[#445E77] p-4 flex justify-end">
              <SatinButton variant="primary" onClick={handleClose} className="min-h-[44px] px-8">
                <Check className="w-4 h-4" /> Done
              </SatinButton>
            </div>
          </>
        ) : (
          <>
            {/* Progress Bar */}
            <div className="px-4 pt-3">
              <div className="flex gap-1">
                {[1, 2, 3, 4].map((s) => (
                  <div
                    key={s}
                    className={`h-1 flex-1 rounded-full transition-colors ${s <= step ? 'bg-[#0C55C0]' : 'bg-[#132A42]'}`}
                  />
                ))}
              </div>
            </div>

            {/* Error */}
            {error && (
              <div role="alert" className="mx-4 mt-3 p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
                <p className="text-sm text-[#EF4444]">{error}</p>
              </div>
            )}

            {/* Content */}
            <div className="p-4 space-y-4">
              {/* Step 1: ID & Personal Info */}
              {step === 1 && (
                <>
                  <p className="text-sm text-[#BDD0E2] font-medium">Identification</p>

                  {/* ID capture: camera or hardware scanner */}
                  <SatinPanel depth="inset" className="p-4 space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                      <SatinButton
                        variant="card"
                        onClick={() => { setIdNotice(null); setShowIdCapture(true); }}
                        className="py-5 px-3 flex flex-col items-center gap-2 text-center"
                      >
                        <ScanLine className="w-7 h-7 text-[#F2F7FF]" />
                        <span className="text-sm font-medium text-[#F2F7FF]">Scan ID</span>
                        <span className="text-xs text-[#9FB3C8] text-center">Camera - Front And Back</span>
                      </SatinButton>
                      <SatinButton
                        variant="card"
                        pressed={wedgeOpen || serialState.status === 'connected' || flatbedState.status === 'connected' || flatbedState.status === 'scanning'}
                        onClick={() => { setIdNotice(null); setWedgeOpen((open) => !open); }}
                        className="py-5 px-3 flex flex-col items-center gap-2 text-center"
                      >
                        {(flatbedState.status === 'connected' || flatbedState.status === 'scanning' || serialState.status === 'connected')
                          ? <Usb className="w-7 h-7 text-[#F2F7FF]" />
                          : <Keyboard className="w-7 h-7 text-[#BDD0E2]" />}
                        <span className="text-sm font-medium text-[#F2F7FF]">ID Scanner</span>
                        <span className="text-xs text-[#9FB3C8] text-center">
                          {(flatbedState.status === 'connected' || flatbedState.status === 'scanning' || serialState.status === 'connected')
                            ? 'USB Scanner Connected'
                            : 'USB Or Keyboard Reader'}
                        </span>
                      </SatinButton>
                    </div>

                    {/* Guided Second-Side Flatbed Prompt (Front -> Flip -> Scan Back, or Back -> Flip -> Scan Front) */}
                    {(needBackScan || needFrontScan) && (
                      <div
                        data-testid="flatbed-flip-side-prompt"
                        className="p-3 rounded-lg bg-[#0C55C0]/15 border border-[#1054AE] space-y-2"
                      >
                        <div className="flex items-start gap-2">
                          <ScanLine className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-[#F2F7FF]">
                              {needBackScan
                                ? 'Front Scanned - Now Flip ID To Scan The Back'
                                : 'Back Barcode Scanned - Now Flip ID To Scan The Front'}
                            </p>
                            <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                              {needBackScan
                                ? 'Place The Back Of The ID Face-Down On The Glass To Capture The Barcode, License Number, And Back Photo.'
                                : 'Place The Front Of The ID Face-Down On The Glass To Capture The Member Profile Photo And Front ID Image.'}
                            </p>
                          </div>
                        </div>
                        {(flatbedState.status === 'connected' || flatbedState.status === 'scanning') && (
                          <SatinButton
                            variant="primary"
                            size="sm"
                            disabled={flatbedState.status === 'scanning' || flatbedDecoding}
                            onClick={handleScanFlatbed}
                            data-testid="scan-second-side-button"
                            className="w-full py-2 justify-center text-xs font-semibold"
                          >
                            {(flatbedState.status === 'scanning' || flatbedDecoding)
                              ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              : <ScanLine className="w-3.5 h-3.5" />}
                            {flatbedPrimaryButtonLabel}
                          </SatinButton>
                        )}
                      </div>
                    )}

                    {(flatbedState.status === 'connected' || flatbedState.status === 'scanning') && !wedgeOpen && !needBackScan && !needFrontScan && (
                      <div
                        data-testid="usb-flatbed-connected-banner"
                        className="p-3 rounded-lg bg-[#0C55C0]/10 border border-[#1054AE]/40 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <ScanLine className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                          <p className="text-xs text-[#F2F7FF] truncate">
                            {flatbedState.deviceLabel} Ready - Place ID Face-Down On Glass
                          </p>
                        </div>
                        <SatinButton
                          variant="primary"
                          size="sm"
                          disabled={flatbedState.status === 'scanning' || flatbedDecoding}
                          onClick={handleScanFlatbed}
                          className="px-3.5 py-2 flex-shrink-0"
                        >
                          {(flatbedState.status === 'scanning' || flatbedDecoding)
                            ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            : <ScanLine className="w-3.5 h-3.5" />}
                          {flatbedPrimaryButtonLabel}
                        </SatinButton>
                      </div>
                    )}

                    {serialState.status === 'connected' && flatbedState.status !== 'connected' && flatbedState.status !== 'scanning' && !wedgeOpen && (
                      <div
                        data-testid="usb-scanner-connected-banner"
                        className="p-2.5 rounded-lg bg-[#0C55C0]/10 border border-[#1054AE]/40 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Usb className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                          <p className="text-xs text-[#F2F7FF] truncate">
                            {serialState.deviceLabel} Ready ({serialState.baudRate} Baud) - Slide In Barcode Slot Or Swipe MagStripe
                          </p>
                        </div>
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          onClick={() => setWedgeOpen(true)}
                          className="px-3 py-1.5 flex-shrink-0"
                        >
                          Settings
                        </SatinButton>
                      </div>
                    )}

                    {wedgeOpen && (
                      <div className="space-y-3 pt-1">
                        {usbSupported && (
                          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#445E77] space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <ScanLine className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                <span className="text-xs font-semibold text-[#F2F7FF]">
                                  {(flatbedState.status === 'connected' || flatbedState.status === 'scanning')
                                    ? `Connected: ${flatbedState.deviceLabel}`
                                    : 'M280 Flatbed Glass Scanner (USB)'}
                                </span>
                              </div>
                              {(flatbedState.status === 'connected' || flatbedState.status === 'scanning') && (
                                <SatinButton
                                  variant="secondary"
                                  size="sm"
                                  onClick={handleDisconnectFlatbed}
                                  className="px-3 py-1.5 flex-shrink-0"
                                >
                                  <Unplug className="w-3.5 h-3.5" /> Disconnect
                                </SatinButton>
                              )}
                            </div>

                            {(flatbedState.status === 'connected' || flatbedState.status === 'scanning') ? (
                              <>
                                <SatinButton
                                  variant="primary"
                                  disabled={flatbedState.status === 'scanning' || flatbedDecoding}
                                  onClick={handleScanFlatbed}
                                  data-testid="scan-flatbed-button"
                                  className="w-full py-2.5 px-4 text-sm font-semibold justify-center"
                                >
                                  {(flatbedState.status === 'scanning' || flatbedDecoding)
                                    ? <Loader2 className="w-4 h-4 animate-spin" />
                                    : <ScanLine className="w-4 h-4" />}
                                  {flatbedPrimaryButtonLabel}
                                </SatinButton>
                                <p className="text-xs text-[#9FB3C8]" data-testid="flatbed-hint">
                                  {flatbedHandsFree
                                    ? 'Place The ID Face-Down On The Glass. It Scans By Itself. Lift, Flip And Place It Again For The Back.'
                                    : 'Place Front Or Back Of ID Face-Down On The Glass, Then Click Scan Or Press The Scanner Button.'}
                                </p>
                                <label className="flex items-center justify-between gap-3 text-xs text-[#F2F7FF] cursor-pointer select-none">
                                  <span>Hands-Free: Scan As Soon As An ID Is Placed</span>
                                  <input
                                    type="checkbox"
                                    role="switch"
                                    data-testid="flatbed-auto-trigger"
                                    checked={flatbedHandsFree}
                                    onChange={(e) => {
                                      const next = e.target.checked;
                                      writeFlatbedAutoTrigger(next);
                                      setFlatbedHandsFree(next);
                                      const flatbed = flatbedRef.current || getSharedFlatbedScanner();
                                      if (flatbed && typeof flatbed.setAutoTrigger === 'function') flatbed.setAutoTrigger(next);
                                    }}
                                    className="h-4 w-4 accent-[#2D53D3]"
                                  />
                                </label>
                              </>
                            ) : (
                              <>
                                <SatinButton
                                  variant="primary"
                                  disabled={flatbedState.status === 'connecting'}
                                  onClick={handleConnectFlatbed}
                                  className="w-full py-2.5 px-4 text-xs font-semibold justify-center"
                                >
                                  {flatbedState.status === 'connecting'
                                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    : <Usb className="w-3.5 h-3.5" />}
                                  {flatbedState.status === 'connecting' ? 'Connecting Flatbed...' : 'Connect M280 Flatbed Glass'}
                                </SatinButton>
                                <p className="text-xs text-[#9FB3C8]">
                                  Pairs The M280 Glass Imager So You Can Scan IDs Directly Off The Flatbed.
                                </p>
                              </>
                            )}

                            {flatbedError && (
                              <p className="text-xs text-[#EF4444]" role="alert">{flatbedError}</p>
                            )}
                          </div>
                        )}

                        {serialSupported ? (
                          <div className="p-3 rounded-lg bg-[#0A1829] border border-[#445E77] space-y-2.5">
                            <div className="flex items-center gap-2">
                              <Usb className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                              <span className="text-xs font-semibold text-[#F2F7FF]">
                                {serialState.status === 'connected'
                                  ? `Connected: ${serialState.deviceLabel}`
                                  : 'USB Barcode Slot / MagStripe Reader'}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              {serialState.status === 'connected' ? (
                                <>
                                  <SatinButton
                                    variant="primary"
                                    size="sm"
                                    disabled={pingingSlot}
                                    onClick={handlePingSlotScanner}
                                    className="px-3.5 py-2"
                                  >
                                    {pingingSlot ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                                    {pingingSlot ? 'Testing...' : 'Test Slot Reader'}
                                  </SatinButton>
                                  <SatinButton
                                    variant="secondary"
                                    size="sm"
                                    onClick={handleDisconnectUsbScanner}
                                    className="px-3.5 py-2"
                                  >
                                    <Unplug className="w-3.5 h-3.5" /> Disconnect
                                  </SatinButton>
                                </>
                              ) : (
                                <SatinButton
                                  variant={usbSupported ? 'secondary' : 'primary'}
                                  disabled={serialState.status === 'connecting'}
                                  onClick={handleConnectUsbScanner}
                                  className="w-full py-2.5 px-4 text-xs font-semibold justify-center"
                                >
                                  {serialState.status === 'connecting'
                                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    : <Usb className="w-3.5 h-3.5" />}
                                  {serialState.status === 'connecting' ? 'Connecting...' : 'Connect USB Scanner'}
                                </SatinButton>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#9FB3C8]">
                              <span>
                                {serialState.status === 'connected'
                                  ? 'Slide ID Through The Narrow Vertical Barcode Slot Or Swipe MagStripe.'
                                  : 'Pairs The Side Barcode Slot And MagStripe Reader (E-Seek / COM).'}
                              </span>
                              <SatinButton
                                variant="ghost"
                                size="sm"
                                onClick={() => setShowBaudSelect((v) => !v)}
                                className="px-2.5 py-1 text-[11px]"
                              >
                                Speed: {serialBaudRate} Baud
                              </SatinButton>
                            </div>

                            {showBaudSelect && (
                              <label className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#445E77]/60 text-xs text-[#9FB3C8]">
                                <span>Connection Speed (Advanced)</span>
                                <select
                                  aria-label="USB Scanner Baud Rate"
                                  value={serialBaudRate}
                                  onChange={(e) => handleBaudRateChange(e.target.value)}
                                  className="px-2.5 py-1.5 bg-[#132A42] border border-[#5A7590] rounded text-xs text-[#F2F7FF] focus:border-[#1054AE] focus:outline-none"
                                >
                                  {SUPPORTED_BAUD_RATES.map((rate) => (
                                    <option key={rate} value={rate}>
                                      {rate}{rate === DEFAULT_BAUD_RATE ? ' (E-Seek)' : ''}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}

                            {serialState.status === 'connected' && serialActivity && (
                              <p data-testid="usb-scanner-activity" className="text-[11px] text-[#9FB3C8]">
                                Last Signal: {serialActivity.byteLength} Bytes
                                {serialActivity.likelyBaudMismatch ? ' - Unreadable (Check Baud Rate)' : ''}
                              </p>
                            )}

                            {serialError && (
                              <p className="text-xs text-[#EF4444]" role="alert">{serialError}</p>
                            )}
                          </div>
                        ) : (
                          <p className="text-xs text-[#9FB3C8]">
                            Direct USB Serial Scanners (Such As E-Seek M280) Require Chrome Or Edge On Mac Or Windows.
                            On iPad Or Safari, Use Camera Scan Above Or A Bluetooth Keyboard-Wedge Scanner Below.
                          </p>
                        )}

                        {(showWedgeInput || (serialState.status !== 'connected' && flatbedState.status !== 'connected' && flatbedState.status !== 'scanning')) ? (
                          <div className="space-y-1.5">
                            <p className="text-xs text-[#BDD0E2]">
                              Keyboard-Wedge Reader (USB/Bluetooth HID): Click The Box Below And Scan The ID.
                            </p>
                            <textarea
                              ref={wedgeRef}
                              rows={2}
                              onChange={(e) => handleWedgeInput(e.target.value)}
                              onBlur={() => { if (wedgeRef.current) wedgeRef.current.value = ''; }}
                              className="w-full px-3 py-2.5 bg-[#132A42] border border-[#1054AE] rounded-lg text-[#F2F7FF] text-xs font-mono focus:outline-none resize-none"
                              placeholder="Waiting For The ID Scanner..."
                              aria-label="ID Scanner Input"
                            />
                          </div>
                        ) : (
                          <SatinButton
                            variant="ghost"
                            size="sm"
                            onClick={() => setShowWedgeInput(true)}
                            className="px-3 py-1.5 text-xs"
                          >
                            Or Use Keyboard-Wedge Reader Box
                          </SatinButton>
                        )}

                        <div>
                          <SatinButton
                            variant="ghost"
                            size="sm"
                            onClick={() => { if (wedgeRef.current) wedgeRef.current.value = ''; setWedgeOpen(false); }}
                            className="px-3 py-1.5"
                          >
                            Hide Scanner Controls
                          </SatinButton>
                        </div>
                      </div>
                    )}

                    {idNotice && (
                      <div className={`p-2.5 rounded-lg flex items-start gap-2 border ${idNotice.tone === 'ok'
                        ? 'bg-[#0C55C0]/10 border-[#1054AE]/30'
                        : 'bg-[#1054AE]/10 border-[#1054AE]/30'}`}>
                        {idNotice.tone === 'ok'
                          ? <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                          : <AlertCircle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" />}
                        <p className="text-xs text-[#F2F7FF]">
                          {idNotice.text}
                          {idSource === 'camera' && idNotice.tone === 'ok' && !idImagesAttached.front && !idImagesAttached.back && (
                            <span className="text-[#9FB3C8]"> Never Saved To Device.</span>
                          )}
                        </p>
                      </div>
                    )}

                    {(idImagesAttached.front || idImagesAttached.back) && (
                      <div
                        data-testid="id-images-ready-badge"
                        className="p-2.5 rounded-lg bg-[#0C55C0]/10 border border-[#1054AE]/40 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-[#F2F7FF]">
                              ID Images Ready (Club Database Only - Never Saved To Device)
                            </p>
                            <p className="text-[11px] text-[#BDD0E2]">{idImagesStatus}</p>
                          </div>
                        </div>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={clearPendingIdImages}
                          className="px-2.5 py-1 text-xs flex-shrink-0"
                        >
                          Clear
                        </SatinButton>
                      </div>
                    )}

                    {/* ID Capture Requirement Status Chips + Supervisor PIN Exception */}
                    <div className="space-y-2 pt-1" data-testid="id-capture-status-chips">
                      <div className="flex flex-wrap items-center gap-2">
                        {isPassport ? (
                          <span
                            data-testid="passport-mrz-status-chip"
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                              idImagesAttached.front
                                ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]'
                                : 'bg-[#0A1829] border-[#445E77] text-[#BDD0E2]'
                            }`}
                          >
                            {idImagesAttached.front ? <Check className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
                            {idImagesAttached.front ? 'Passport MRZ: Captured' : 'Passport MRZ: Required'}
                          </span>
                        ) : (
                          <>
                            <span
                              data-testid="front-id-status-chip"
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                                idImagesAttached.front
                                  ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]'
                                  : 'bg-[#0A1829] border-[#445E77] text-[#BDD0E2]'
                              }`}
                            >
                              {idImagesAttached.front ? <Check className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
                              {idImagesAttached.front ? 'Front ID: Captured' : (requireFrontAndBack ? 'Front ID: Required' : 'Front ID: Optional')}
                            </span>
                            <span
                              data-testid="back-id-status-chip"
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                                idImagesAttached.back
                                  ? 'bg-[#1054AE]/25 border-[#1054AE] text-[#F2F7FF]'
                                  : 'bg-[#0A1829] border-[#445E77] text-[#BDD0E2]'
                              }`}
                            >
                              {idImagesAttached.back ? <Check className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
                              {idImagesAttached.back ? 'Back ID: Captured' : (requireFrontAndBack ? 'Back ID: Required' : 'Back ID: Optional')}
                            </span>
                          </>
                        )}
                      </div>

                      {requireFrontAndBack && !normalIdCaptureComplete && (
                        <div>
                          <SatinButton
                            variant="ghost"
                            size="sm"
                            type="button"
                            data-testid="supervisor-id-exception-toggle"
                            onClick={() => setIdExceptionOpen((open) => !open)}
                            className="px-2 py-1 text-[11px] text-[#BDD0E2]"
                          >
                            <Lock className="w-3 h-3" />
                            Supervisor Exception (Damaged / Unreadable ID)
                          </SatinButton>
                          {idExceptionOpen && (
                            <div
                              data-testid="supervisor-id-exception-panel"
                              className="mt-2 p-3 rounded-lg bg-[#0A1829] border border-[#445E77] space-y-2.5"
                            >
                              <p className="text-[11px] font-semibold text-[#F2F7FF]">
                                Owner Or Supervisor PIN Required To Approve Missing ID Scan
                              </p>
                              <div>
                                <label className="block text-[11px] text-[#BDD0E2] mb-1">Exception Reason *</label>
                                <input
                                  type="text"
                                  maxLength={500}
                                  value={idExceptionReason}
                                  onChange={(e) => { setIdExceptionReason(e.target.value); setError(''); }}
                                  data-testid="id-exception-reason-input"
                                  placeholder="Damaged Barcode, Temporary Paper ID, Or Worn Card"
                                  className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-xs focus:border-[#1054AE] focus:outline-none"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] text-[#BDD0E2] mb-1">Supervisor PIN *</label>
                                <input
                                  type="password"
                                  inputMode="numeric"
                                  autoComplete="off"
                                  maxLength={6}
                                  value={idExceptionPin}
                                  onChange={(e) => { setIdExceptionPin(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(''); }}
                                  data-testid="id-exception-pin-input"
                                  placeholder="Enter 4-6 Digit Owner Or Supervisor PIN"
                                  className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-xs font-mono tracking-widest focus:border-[#1054AE] focus:outline-none"
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Front-vs-Back Tamper Cross-Check Mismatch Alert */}
                    {crossCheckResult?.status === 'mismatch' && (
                      <div
                        role="alert"
                        data-testid="id-mismatch-alert-banner"
                        className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/60 space-y-1.5"
                      >
                        <div className="flex items-center gap-2 text-xs font-bold text-[#EF4444]">
                          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                          <span>ID Mismatch Detected - Inspect Card Physically</span>
                        </div>
                        <ul className="space-y-1 text-[11px] text-[#F2F7FF] pl-6 list-disc">
                          {crossCheckResult.mismatches.map((mm) => (
                            <li key={mm.field}>
                              {mm.label}: Front &quot;{mm.front}&quot; Vs Back &quot;{mm.back}&quot;
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Instant Pre-Check: Checking Member Eligibility Indicator */}
                    {preCheckPending && (
                      <div
                        role="status"
                        data-testid="precheck-loading-indicator"
                        className="p-2.5 rounded-lg bg-[#0C55C0]/10 border border-[#1054AE]/40 flex items-center gap-2 text-xs text-[#BDD0E2]"
                      >
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F2F7FF] flex-shrink-0" />
                        <span>Checking Member Eligibility...</span>
                      </div>
                    )}

                    {/* Instant Pre-Check: Banned / Self-Excluded Block */}
                    {preCheckState.excluded && (
                      <div
                        role="alert"
                        data-testid="precheck-excluded-banner"
                        className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/60 flex items-start gap-2"
                      >
                        <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <p className="text-xs font-bold text-[#EF4444]">
                            Player Is Banned Or Self-Excluded - Cannot Enroll
                          </p>
                          {preCheckState.exclusionReason && (
                            <p className="text-[11px] text-[#F2F7FF]">{preCheckState.exclusionReason}</p>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Instant Pre-Check: Verification Error Banner (Fail-Closed) */}
                    {preCheckState.error && !preCheckState.excluded && (
                      <div
                        role="alert"
                        data-testid="precheck-error-banner"
                        className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/60 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
                          <p className="text-xs text-[#FCA5A5]">{preCheckState.error}</p>
                        </div>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          type="button"
                          data-testid="retry-precheck-button"
                          onClick={() => setPreCheckRetryNonce((n) => n + 1)}
                          className="px-2.5 py-1 text-[11px] flex-shrink-0"
                        >
                          <RefreshCw className="w-3 h-3" /> Retry Pre-Check
                        </SatinButton>
                      </div>
                    )}

                    {/* Instant Pre-Check: Returning / Expired Existing Member Fast-Path */}
                    {preCheckState.duplicateMember && !preCheckState.excluded && (() => {
                      const existing = preCheckState.duplicateMember;
                      const existingNeedsRenewal = isDuplicateMemberExpiredOrInactive(existing);
                      const existingFullName = `${existing.first_name || ''} ${existing.last_name || ''}`.trim();
                      const openExistingProfile = () => {
                        if (typeof onOpenExistingMember === 'function') {
                          onOpenExistingMember(existing);
                          return;
                        }
                        if (existing?.id && router && typeof router.push === 'function') {
                          handleHandoffNavigation(`/commander/members/${encodeURIComponent(existing.id)}`);
                        }
                      };
                      // Renewal happens right here (QuickRenewPanel), not in the Cashier.
                      const openOneTapRenewal = () => {
                        if (!existing?.id) {
                          openExistingProfile();
                          return;
                        }
                        setQuickRenewMember(existing);
                      };
                      if (quickRenewMember?.id && existing?.id && String(quickRenewMember.id) === String(existing.id)) {
                        return (
                          <QuickRenewPanel
                            venueId={venueId}
                            member={existing}
                            scan={{ id_number: form.id_number, id_state: form.id_state, id_expiry: sanitizeDateField(form.id_expiry) }}
                            venueLogoUrl={venueReceiptLogo}
                            onClose={() => setQuickRenewMember(null)}
                            onOpenCashier={() => handleHandoffNavigation(`/commander/cashier?action=membership&member_id=${encodeURIComponent(existing.id)}`)}
                            onRenewed={(renewed) => { onMemberSynced?.(renewed); broadcastChange('members'); }}
                          />
                        );
                      }
                      return (
                        <div
                          data-testid="precheck-duplicate-member-card"
                          className="p-3 rounded-lg bg-[#0C55C0]/15 border border-[#1054AE] space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-[#F2F7FF]">
                                Existing Club Member Found: {existing.first_name} {existing.last_name}
                              </p>
                              <p className="text-[11px] text-[#BDD0E2] mt-0.5">
                                {existing.member_number ? `Member #${existing.member_number} - ` : ''}
                                Status: {String(existing.membership_status || 'Unknown').toUpperCase()}
                                {existing.membership_tier ? ` - Tier: ${String(existing.membership_tier).toUpperCase()}` : ''}
                                {existing.membership_expires
                                  ? ` - Expires ${new Date(existing.membership_expires).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
                                  : ''}
                              </p>
                            </div>
                          </div>
                          {existingNeedsRenewal ? (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <SatinButton
                                variant="primary"
                                size="sm"
                                type="button"
                                data-testid="open-existing-member-button"
                                onClick={openOneTapRenewal}
                                className="w-full min-h-[44px] sm:min-h-[40px] justify-center text-xs font-semibold"
                              >
                                <CreditCard className="w-3.5 h-3.5" /> Renew Membership
                              </SatinButton>
                              <SatinButton
                                variant="secondary"
                                size="sm"
                                type="button"
                                data-testid="view-existing-member-profile-button"
                                onClick={openExistingProfile}
                                className="w-full min-h-[44px] sm:min-h-[40px] justify-center text-xs font-semibold"
                              >
                                <UserCheck className="w-3.5 h-3.5" /> View Member Profile
                              </SatinButton>
                            </div>
                          ) : (
                            <SatinButton
                              variant="primary"
                              size="sm"
                              type="button"
                              data-testid="open-existing-member-button"
                              onClick={openExistingProfile}
                              className="w-full min-h-[44px] sm:min-h-[40px] justify-center text-xs font-semibold"
                            >
                              <UserCheck className="w-3.5 h-3.5" /> View Member Profile
                            </SatinButton>
                          )}
                        </div>
                      );
                    })()}

                    {/* Hard Under-Minimum-Age Block */}
                    {isUnderMinimumAge && (
                      <div
                        role="alert"
                        data-testid="under-minimum-age-banner"
                        className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/60 flex items-center gap-2"
                      >
                        <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
                        <p className="text-xs font-bold text-[#EF4444]">
                          Player Must Be At Least {minAgeYears} Years Old To Enroll (Age {computedAgeYears})
                        </p>
                      </div>
                    )}

                    {/* Expired ID Supervisor Override */}
                    {isIdExpired && (
                      <div
                        role="alert"
                        data-testid="expired-id-override-banner"
                        className="p-3 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/50 space-y-2"
                      >
                        <div className="flex items-center gap-2 text-xs font-bold text-[#EF4444]">
                          <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                          <span>ID Is Expired - Owner Or Supervisor PIN Required To Override</span>
                        </div>
                        <div>
                          <label className="block text-[11px] text-[#BDD0E2] mb-1">Supervisor Override PIN *</label>
                          <input
                            type="password"
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={6}
                            value={expiredIdOverridePin}
                            onChange={(e) => { setExpiredIdOverridePin(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(''); }}
                            data-testid="expired-id-override-pin-input"
                            placeholder="Enter 4-6 Digit Owner Or Supervisor PIN"
                            className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-xs font-mono tracking-widest focus:border-[#1054AE] focus:outline-none"
                          />
                        </div>
                      </div>
                    )}

                    <div className="border-t border-[#445E77] pt-3">
                      {showCamera ? (
                        <div className="space-y-3">
                          <video ref={videoRef} autoPlay playsInline muted className="w-full rounded-lg bg-black" />
                          <div className="flex gap-2">
                            <SatinButton variant="primary" onClick={capturePhoto} className="flex-1 min-h-[44px]">
                              <Camera className="w-4 h-4" /> Capture Photo
                            </SatinButton>
                            <SatinButton variant="secondary" onClick={stopCamera} className="min-h-[44px]">
                              Cancel
                            </SatinButton>
                          </div>
                        </div>
                      ) : form.photo_url ? (
                        <div className="text-center space-y-2" data-testid="step1-portrait-preview">
                          <img src={form.photo_url} alt="Member" className="w-28 h-28 object-cover rounded-full mx-auto border-2 border-[#1054AE]" />
                          {portraitQuality && !portraitQuality.ok && (
                            <div
                              role="status"
                              data-testid="portrait-quality-warning"
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/50 text-[11px] font-semibold text-[#FCA5A5]"
                            >
                              <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                              <span>{sanitizeWarningText(portraitQuality.message) || 'ID Photo Quality Warning - Consider Retaking Live Photo.'}</span>
                            </div>
                          )}
                          <p className="text-[11px] text-[#9FB3C8]">
                            Member Profile Photo (Players Can Also Update This Anytime In Smarter.Poker)
                          </p>
                          <div className="flex items-center justify-center gap-2">
                            <SatinButton
                              variant="secondary"
                              size="sm"
                              data-testid="retake-live-photo-button"
                              onClick={startCamera}
                            >
                              <Camera className="w-3.5 h-3.5" /> Retake Live Photo
                            </SatinButton>
                            <SatinButton
                              variant="ghost"
                              size="sm"
                              onClick={() => { setPortraitQuality(null); updateForm('photo_url', ''); }}
                            >
                              Remove Photo
                            </SatinButton>
                          </div>
                        </div>
                      ) : (
                        <SatinButton variant="ghost" onClick={startCamera} className="w-full min-h-[44px]">
                          <Camera className="w-4 h-4" />
                          Take Member Photo
                          <span className="text-xs text-[#9FB3C8]">- Auto-Grabbed From ID Scan Or Optional Camera</span>
                        </SatinButton>
                      )}
                    </div>
                  </SatinPanel>

                  {/* Name Fields */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1">First Name *</label>
                      <input
                        type="text"
                        maxLength={100}
                        value={form.first_name}
                        onChange={(e) => updateForm('first_name', e.target.value)}
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                        placeholder="John"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1">Last Name *</label>
                      <input
                        type="text"
                        maxLength={100}
                        value={form.last_name}
                        onChange={(e) => updateForm('last_name', e.target.value)}
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                        placeholder="Smith"
                      />
                    </div>
                  </div>

                  {/* DOB */}
                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                      <Calendar className="w-3 h-3" /> Date Of Birth *
                    </label>
                    <input
                      type="date"
                      aria-label="Date Of Birth"
                      data-testid="member-dob-input"
                      value={form.date_of_birth}
                      onChange={(e) => updateForm('date_of_birth', e.target.value)}
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                    />
                  </div>

                  {/* ID Info */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                        <CreditCard className="w-3 h-3" /> ID Type
                      </label>
                      <select
                        value={form.id_type}
                        onChange={(e) => updateForm('id_type', e.target.value)}
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                      >
                        {ID_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1">ID Number</label>
                      <input
                        type="text"
                        maxLength={64}
                        value={form.id_number}
                        onChange={(e) => updateForm('id_number', e.target.value)}
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                        placeholder="DL12345678"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1">Issuing State</label>
                      <select
                        value={form.id_state}
                        onChange={(e) => updateForm('id_state', e.target.value)}
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                      >
                        <option value="">Select...</option>
                        {form.id_state && !US_STATES.includes(form.id_state) && (
                          <option value={form.id_state}>{form.id_state}</option>
                        )}
                        {US_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1">ID Expiry</label>
                      <input
                        type="date"
                        value={form.id_expiry}
                        onChange={(e) => updateForm('id_expiry', e.target.value)}
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                      />
                    </div>
                  </div>
                </>
              )}

              {/* Step 2: Mandatory Contact Info, Address & Clean Smarter.Poker Account Link */}
              {step === 2 && (
                <>
                  <p className="text-sm text-[#BDD0E2] font-medium">Contact Information</p>

                  {/* Lobby Counter Player Pre-Fill Code Lookup */}
                  <SatinPanel depth="inset" className="p-3 space-y-2" data-testid="lobby-prefill-lookup-bar">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F2F7FF]">
                      <Ticket className="w-3.5 h-3.5 text-[#F2F7FF]" />
                      <span>Player Pre-Fill Code</span>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        maxLength={64}
                        value={prefillCode}
                        onChange={(e) => { setPrefillCode(e.target.value); setPrefillFeedback(null); }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleApplyPrefillCode();
                          }
                        }}
                        data-testid="lobby-prefill-code-input"
                        placeholder="Enter 6-Char Code Or Scan Player Pre-Fill QR"
                        aria-label="Player Pre-Fill Code"
                        className="flex-1 px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-xs font-mono uppercase focus:border-[#1054AE] focus:outline-none"
                      />
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        type="button"
                        disabled={prefillLoading || !prefillCode.trim()}
                        onClick={handleApplyPrefillCode}
                        data-testid="lobby-prefill-apply-button"
                        className="min-h-[44px] sm:min-h-[40px] px-3 text-xs shrink-0"
                      >
                        {prefillLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Apply Code'}
                      </SatinButton>
                    </div>
                    {prefillFeedback && (
                      <p
                        role={prefillFeedback.tone === 'error' ? 'alert' : 'status'}
                        className={`text-[11px] ${prefillFeedback.tone === 'error' ? 'text-[#FCA5A5]' : 'text-[#F2F7FF]'}`}
                      >
                        {prefillFeedback.text}
                      </p>
                    )}
                  </SatinPanel>

                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                      <Mail className="w-3 h-3" /> Email *
                    </label>
                    <input
                      type="email"
                      required
                      maxLength={254}
                      value={form.email}
                      onChange={(e) => updateForm('email', e.target.value)}
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                      placeholder="john@example.com"
                    />
                    {emailSuggestion && (
                      <div className="mt-1.5">
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          type="button"
                          data-testid="email-typo-suggestion-pill"
                          onClick={() => updateForm('email', emailSuggestion.suggestedEmail)}
                          className="px-3 py-1.5 text-xs"
                        >
                          Did You Mean {emailSuggestion.suggestedEmail}?
                        </SatinButton>
                      </div>
                    )}
                    {form.email.trim().length > 0 && !emailReady ? (
                      <p className="text-[11px] text-[#FCA5A5] mt-1">Enter A Valid Email Address To Continue.</p>
                    ) : (
                      <p className="text-[11px] text-[#9FB3C8] mt-1">
                        Sends A Smarter.Poker Signup &amp; Profile Photo Link (Existing Smarter.Poker Members Auto-Connect To This Club).
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                      <Phone className="w-3 h-3" /> Phone *
                    </label>
                    <input
                      type="tel"
                      required
                      maxLength={32}
                      value={form.phone}
                      onChange={(e) => updateForm('phone', e.target.value)}
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                      placeholder="(555) 123-4567"
                    />
                    {!phoneReady && (
                      <p className="text-[11px] text-[#FCA5A5] mt-1">
                        {form.phone.trim().length > 0
                          ? (phoneDigits(form.phone).length > 15
                            ? `Phone Number Must Be 15 Digits Or Fewer (${phoneDigits(form.phone).length} Entered).`
                            : `Enter A Complete 10-Digit Phone Number (${phoneDigits(form.phone).length}/10 Digits).`)
                          : 'Complete Phone Number Is Required To Continue.'}
                      </p>
                    )}
                    <label className="mt-2 inline-flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={sendSmsInvite}
                        onChange={(e) => setSendSmsInvite(e.target.checked)}
                        data-testid="add-member-send-sms-toggle"
                        className="w-4 h-4 rounded border-[#5A7590] bg-[#132A42] accent-[#1054AE]"
                      />
                      <span>Text Smarter.Poker Link To This Phone</span>
                    </label>
                  </div>

                  <p className="text-sm text-[#BDD0E2] font-medium mt-4 flex items-center gap-1">
                    <MapPin className="w-3 h-3" /> Address
                  </p>

                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1">Street</label>
                    <input
                      type="text"
                      maxLength={200}
                      value={form.address_street}
                      onChange={(e) => updateForm('address_street', e.target.value)}
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                      placeholder="123 Main St"
                    />
                  </div>

                  <div className="grid grid-cols-4 gap-3">
                    <div className="col-span-2">
                      <label className="block text-xs text-[#BDD0E2] mb-1">City</label>
                      <input
                        type="text"
                        maxLength={100}
                        value={form.address_city}
                        onChange={(e) => updateForm('address_city', e.target.value)}
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                        placeholder="City"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1">State</label>
                      <select
                        value={form.address_state}
                        onChange={(e) => updateForm('address_state', e.target.value)}
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                      >
                        <option value="">--</option>
                        {US_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1">ZIP</label>
                      <input
                        type="text"
                        value={form.address_zip}
                        onChange={(e) => updateForm('address_zip', e.target.value)}
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                        placeholder="40202"
                        maxLength={20}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                      <FileText className="w-3 h-3" /> Notes
                    </label>
                    <textarea
                      maxLength={2000}
                      value={form.notes}
                      onChange={(e) => updateForm('notes', e.target.value)}
                      className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none resize-none"
                      rows={2}
                      placeholder="Optional Notes About This Member..."
                    />
                  </div>

                  {/* Smarter.Poker Player Account Link (Displayed by Name + Birth Month & Year) */}
                  <SatinPanel depth="inset" className="p-3 space-y-2.5" data-testid="add-member-profile-picker">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5">
                        <Link2 className="w-3.5 h-3.5 text-[#F2F7FF]" />
                        Smarter.Poker Player Account (Optional)
                      </p>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        selectedProfile
                          ? 'bg-[#1054AE]/20 text-[#F2F7FF] border border-[#1054AE]/40'
                          : 'bg-[#132A42] text-[#9FB3C8] border border-[#445E77]'
                      }`}>
                        {selectedProfile ? 'Linked' : 'Unlinked'}
                      </span>
                    </div>
                    <p className="text-xs text-[#9FB3C8]">
                      Link Now By Name &amp; Birth Month/Year, Or Leave Unlinked To Auto-Match Or Email A Signup Link.
                    </p>

                    {selectedProfile ? (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#132A42] border border-[#1054AE]/60">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-[#F2F7FF] truncate flex items-center gap-1.5">
                            <UserCheck className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0" />
                            <span>{profileDisplayName(selectedProfile)}</span>
                          </p>
                          <p className="text-[11px] text-[#BDD0E2] truncate">
                            {profileBirthSubtitle(selectedProfile)}
                          </p>
                        </div>
                        <SatinButton
                          variant="ghost"
                          size="sm"
                          onClick={() => setSelectedProfile(null)}
                          className="min-h-[44px]"
                        >
                          Remove
                        </SatinButton>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <div className="relative">
                          <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="text"
                            value={profileQuery}
                            onChange={(e) => setProfileQuery(e.target.value)}
                            placeholder="Search By Player Name..."
                            aria-label="Search Smarter.Poker Player Accounts"
                            className="w-full pl-9 pr-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm placeholder-[#9FB3C8] focus:border-[#1054AE] focus:outline-none"
                          />
                        </div>
                        {profileSearching && (
                          <p className="text-xs text-[#BDD0E2] flex items-center gap-1.5">
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#F2F7FF]" />
                            Searching Player Accounts...
                          </p>
                        )}
                        {profileSearchError && (
                          <p className="text-xs text-[#EF4444]" role="alert">{profileSearchError}</p>
                        )}
                        {!profileSearching && !profileSearchError && debouncedProfileQuery.trim().length >= 2 && debouncedProfileQuery.trim() === profileQuery.trim() && profileResults.length === 0 && (
                          <p className="text-xs text-[#9FB3C8]">No Matching Player Accounts Found.</p>
                        )}
                        {profileResults.length > 0 && (
                          <div className="max-h-44 overflow-y-auto space-y-1.5">
                            {profileResults.map((p) => {
                              const taken = Boolean(p.linked_member);
                              return (
                                <div
                                  key={p.id}
                                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0A1829] border border-[#445E77]"
                                >
                                  <div className="min-w-0 flex-1">
                                    <p className="text-xs font-semibold text-[#F2F7FF] truncate">{profileDisplayName(p)}</p>
                                    <p className="text-[11px] text-[#9FB3C8] truncate">
                                      {profileBirthSubtitle(p)}
                                    </p>
                                  </div>
                                  {taken ? (
                                    <span className="text-[11px] text-[#9FB3C8] text-right">
                                      Linked To {p.linked_member.name}
                                    </span>
                                  ) : (
                                    <SatinButton
                                      variant="primary"
                                      size="sm"
                                      onClick={() => {
                                        setSelectedProfile(p);
                                        setProfileQuery('');
                                        setProfileResults([]);
                                        setProfileSearchError('');
                                      }}
                                      className="min-h-[44px]"
                                    >
                                      Link Account
                                    </SatinButton>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </SatinPanel>
                </>
              )}

              {/* Step 3: Mandatory Paid Membership Plan Selection (with Live Prices, No "No Plan") */}
              {step === 3 && (
                <>
                  <div className="flex items-center justify-between">
                    <p className="text-sm text-[#BDD0E2] font-medium flex items-center gap-1.5">
                      <Shield className="w-3.5 h-3.5" /> Select Membership Plan *
                    </p>
                    <span className="text-[11px] text-[#9FB3C8]">Membership Purchase Required</span>
                  </div>

                  {plansLoading ? (
                    <div className="py-8 flex items-center justify-center gap-2 text-sm text-[#BDD0E2]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#F2F7FF]" />
                      <span>Loading Membership Plans...</span>
                    </div>
                  ) : plansError ? (
                    <SatinPanel depth="inset" className="p-4 space-y-3 text-center">
                      <p className="text-xs text-[#FCA5A5]" role="alert">{plansError}</p>
                      <SatinButton variant="secondary" size="sm" onClick={loadMembershipPlans}>
                        <RefreshCw className="w-3.5 h-3.5" /> Retry Loading Plans
                      </SatinButton>
                    </SatinPanel>
                  ) : (
                    <div className="space-y-3" data-testid="membership-plan-options">
                      {plans.map((plan) => {
                        const selected = String(selectedPlanId) === String(plan.planId);
                        return (
                          <SatinButton
                            key={plan.planId}
                            variant="card"
                            pressed={selected}
                            onClick={() => {
                              setSelectedPlanId(plan.planId);
                              updateForm('membership_tier', plan.tier);
                            }}
                            data-testid={`membership-plan-option-${plan.tier}`}
                            className="w-full p-4"
                          >
                            <div className="flex items-center justify-between gap-3 w-full">
                              <div className="flex items-center gap-3 min-w-0">
                                <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${
                                  selected ? 'border-[#1054AE] bg-[#0C55C0]' : 'border-[#9FB3C8]'
                                }`}>
                                  {selected && <Check className="w-3 h-3 text-white" />}
                                </div>
                                <div className="text-left min-w-0">
                                  <div className="font-semibold text-[#F2F7FF] truncate">{plan.label}</div>
                                  <div className="text-xs text-[#BDD0E2] truncate">{plan.description}</div>
                                </div>
                              </div>
                              <div className="text-right flex-shrink-0">
                                <div className="text-base font-bold text-[#F2F7FF]">{formatMoney(plan.price)}</div>
                                <div className="text-[10px] text-[#9FB3C8] uppercase">{plan.tier}</div>
                              </div>
                            </div>
                          </SatinButton>
                        );
                      })}
                    </div>
                  )}

                  {/* Digital Club Rules & Membership Waiver Signature Pad (RAM-Only) */}
                  {requireWaiver && (
                    <SatinPanel depth="inset" className="p-3.5 space-y-3 mt-4" data-testid="club-waiver-signature-section">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5">
                          <PenTool className="w-3.5 h-3.5 text-[#F2F7FF]" />
                          Club Rules &amp; Membership Waiver *
                        </p>
                        <span className="text-[10px] font-mono text-[#9FB3C8]">
                          Version {idSecurity.waiver_version || 'v1'}
                        </span>
                      </div>

                      <div className="max-h-28 overflow-y-auto rounded-lg bg-[#040D18] border border-[#445E77] p-2.5 text-xs text-[#BDD0E2] whitespace-pre-wrap leading-relaxed">
                        {deskWaiverText}
                      </div>

                      <PrefillWaiverStatus
                        prefillWaiver={prefillPresigned || !(waiverHasInk || waiverCapturedInMemory) ? prefillWaiver : null}
                        presigned={prefillPresigned}
                        onResign={() => { clearWaiverSignature(); setWaiverAccepted(false); setError(''); }}
                      />

                      {!prefillPresigned && idSecurity.waiver_method === 'both' && (
                        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Where The Player Signs">
                          {[[false, 'Sign On Screen'], [true, 'Sign On Paper']].map(([paper, label]) => (
                            <SatinButton
                              key={label}
                              type="button"
                              size="sm"
                              variant={signOnPaper === paper ? 'primary' : 'secondary'}
                              aria-pressed={signOnPaper === paper}
                              onClick={() => { if (signOnPaper !== paper) { clearWaiverSignature(); setWaiverAccepted(false); setPaperChosen(paper); setError(''); } }}
                              className="min-h-[44px] justify-center text-xs"
                            >
                              {label}
                            </SatinButton>
                          ))}
                        </div>
                      )}

                      {signOnPaper && (
                        <PaperAgreementStep
                          member={{
                            first_name: form.first_name, last_name: form.last_name, date_of_birth: form.date_of_birth,
                            phone: form.phone, email: form.email, id_type: form.id_type, id_state: form.id_state, id_expiry: form.id_expiry,
                            address: { street: form.address_street, city: form.address_city, state: form.address_state, zip: form.address_zip },
                            plan_id: selectedPlan?.planId,
                          }}
                          version={idSecurity.waiver_version || 'v1'}
                          signed={waiverAccepted}
                          onSignedChange={(on) => { setWaiverAccepted(on); setError(''); }}
                          hasPhoto={waiverCapturedInMemory}
                          onPhoto={(payload) => { pendingWaiverSigRef.current = payload; setWaiverCapturedInMemory(true); }}
                        />
                      )}

                      {!prefillPresigned && !signOnPaper && (<>
                      <label className="flex items-start gap-2.5 text-xs text-[#F2F7FF] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={waiverAccepted}
                          onChange={(e) => { setWaiverAccepted(e.target.checked); setError(''); }}
                          data-testid="waiver-agree-checkbox"
                          className="w-4 h-4 mt-0.5 rounded border-[#5A7590] bg-[#132A42] accent-[#1054AE]"
                        />
                        <span>Member Agrees To Club Rules &amp; Membership Terms</span>
                      </label>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-[#BDD0E2]">
                            {waiverCapturedInMemory && !waiverHasInk
                              ? 'Signature Ready In Memory (Clear To Re-Sign)'
                              : 'Member Signature (Stored Privately - Never Saved To Device)'}
                          </span>
                          <SatinButton
                            variant="ghost"
                            size="sm"
                            type="button"
                            data-testid="waiver-clear-signature-button"
                            onClick={clearWaiverSignature}
                            className="px-2 py-1 text-[11px]"
                          >
                            Clear Signature
                          </SatinButton>
                        </div>
                        <div className="relative rounded-lg overflow-hidden border border-[#5A7590] bg-[#F2F7FF]">
                          <canvas
                            ref={waiverCanvasRef}
                            width={480}
                            height={112}
                            data-testid="waiver-signature-canvas"
                            onPointerDown={handleWaiverPointerDown}
                            onPointerMove={handleWaiverPointerMove}
                            onPointerUp={handleWaiverPointerEnd}
                            onPointerCancel={handleWaiverPointerEnd}
                            style={{ touchAction: 'none' }}
                            className="w-full h-28 block cursor-crosshair"
                          />
                          {!waiverHasInk && !waiverCapturedInMemory && (
                            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                              <span className="text-xs font-medium text-[#445E77]">
                                Sign Here With Finger Or Stylus
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                      </>)}
                    </SatinPanel>
                  )}
                </>
              )}

              {/* Step 4: Collect Payment, Employee PIN, Instant Receipt & Account Creation */}
              {step === 4 && (
                <>
                  <p className="text-sm text-[#BDD0E2] font-medium">Collect Payment &amp; Confirm Member</p>

                  {/* Compact Member Summary */}
                  <SatinPanel depth="inset" className="p-3.5 space-y-2.5">
                    <div className="flex items-center gap-3">
                      {form.photo_url ? (
                        <img src={form.photo_url} alt="Member" className="w-12 h-12 object-cover rounded-full border border-[#445E77] flex-shrink-0" />
                      ) : (
                        <div className="w-12 h-12 rounded-full bg-[#132A42] border border-[#445E77] flex items-center justify-center flex-shrink-0">
                          <User className="w-5 h-5 text-[#BDD0E2]" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <h3 className="text-base font-bold text-[#F2F7FF] truncate">{form.first_name} {form.last_name}</h3>
                        <p className="text-xs text-[#BDD0E2] truncate">{form.email} · {form.phone}</p>
                        {form.id_number && (
                          <p className="text-[11px] text-[#9FB3C8] truncate">
                            ID: {form.id_number}{form.id_state ? ` (${form.id_state})` : ''}
                          </p>
                        )}
                      </div>
                    </div>

                    {selectedProfile && (
                      <div className="text-xs text-[#BDD0E2] pt-1.5 border-t border-[#445E77]/50">
                        <span className="text-[#9FB3C8]">Player Account:</span>{' '}
                        <span className="text-[#F2F7FF] font-medium">
                          {profileDisplayName(selectedProfile)}
                          {selectedProfile.birth_month_year ? ` (${selectedProfile.birth_month_year})` : ''}
                        </span>
                      </div>
                    )}

                    {(idImagesAttached.front || idImagesAttached.back) && (
                      <div
                        data-testid="review-id-images-ready-badge"
                        className="p-2.5 rounded-lg bg-[#0C55C0]/10 border border-[#1054AE]/40 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-[#F2F7FF]">
                              ID Images Ready (Club Database Only - Never Saved To Device)
                            </p>
                            <p className="text-[11px] text-[#BDD0E2]">{idImagesStatus}</p>
                          </div>
                        </div>
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          onClick={clearPendingIdImages}
                          className="px-2.5 py-1 text-xs flex-shrink-0"
                        >
                          Clear
                        </SatinButton>
                      </div>
                    )}
                  </SatinPanel>

                  {/* Payment Collection Card */}
                  <SatinPanel depth="inset" className="p-4 space-y-3.5" data-testid="enrollment-payment-panel">
                    <div className="flex items-center justify-between pb-2.5 border-b border-[#445E77]/60">
                      <div>
                        <p className="text-xs text-[#9FB3C8]">Membership Plan</p>
                        <p className="text-sm font-bold text-[#F2F7FF]">{selectedPlan?.label || 'Membership'}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs text-[#9FB3C8]">Amount Due</p>
                        <p className="text-xl font-bold text-[#F2F7FF]" data-testid="enrollment-amount-due">
                          {formatMoney(amountDueTotal)}
                        </p>
                      </div>
                    </div>

                    <MemberBundleAddon
                      venueId={venueId}
                      value={bundleAddon}
                      onChange={(next) => {
                        setBundleAddon(next);
                        setError('');
                        // A tournament entry is paid in cash or chips, never a card.
                        if (next?.kind === 'tournament') setPaymentMethod((m) => buyInPaymentMethod(m) || 'cash');
                      }}
                      disabled={submitting}
                    />

                    {/* Payment Method */}
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1.5">Payment Method *</label>
                      <div className="grid grid-cols-4 gap-1.5">
                        {(bundleAddon?.kind === 'tournament' ? BUY_IN_PAYMENT_METHOD_OPTIONS : CASH_TX_PAYMENT_METHOD_OPTIONS).map((m) => (
                          <SatinButton
                            key={m.value}
                            variant={paymentMethod === m.value ? 'primary' : 'secondary'}
                            size="sm"
                            onClick={() => {
                              setPaymentMethod(m.value);
                              if (m.value !== 'cash' && selectedPlan && selectedPlan.price > 0) {
                                setAmountCollected(amountDueTotal.toFixed(2));
                              }
                              setError('');
                            }}
                            className="px-1.5 py-2 text-xs justify-center"
                          >
                            {m.label}
                          </SatinButton>
                        ))}
                      </div>
                    </div>

                    {/* Amount Collected */}
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                        <DollarSign className="w-3 h-3" /> Payment Amount Collected *
                      </label>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="0.01"
                        min={amountDueTotal}
                        value={amountCollected}
                        onChange={(e) => { setAmountCollected(e.target.value); setError(''); }}
                        aria-label="Payment Amount Collected"
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm font-semibold focus:border-[#1054AE] focus:outline-none"
                      />
                      {paymentMethod === 'cash' && changeDue > 0 && (
                        <p className="text-xs text-[#F2F7FF] font-semibold mt-1">
                          Change Due To Member: {formatMoney(changeDue)}
                        </p>
                      )}
                      {amountCollected !== '' && !collectedValid && (
                        <p className="text-[11px] text-[#FCA5A5] mt-1">
                          Payment Collected Must Be At Least {formatMoney(amountDueTotal)}.
                        </p>
                      )}
                    </div>

                    {/* Employee PIN Confirmation */}
                    <div>
                      <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                        <Lock className="w-3 h-3" /> Employee PIN (Confirm Payment Accepted) *
                      </label>
                      <input
                        type="password"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={staffPin}
                        onChange={(e) => { setStaffPin(e.target.value.replace(/\D/g, '').slice(0, 6)); setError(''); }}
                        placeholder="Enter 4-6 Digit Staff PIN"
                        aria-label="Employee PIN"
                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm tracking-widest font-mono focus:border-[#1054AE] focus:outline-none"
                      />
                      <p className="text-[11px] text-[#9FB3C8] mt-1">
                        {getMemberCardPrintPrefs().autoPrintOnEnroll !== false
                          ? 'Confirming Your PIN Posts Payment, Prints The Receipt, Creates The Account, And Auto-Prints The Member QR Code Sticker.'
                          : 'Confirming Your PIN Posts Payment, Prints The Receipt, And Creates The Member Account.'}
                      </p>
                    </div>
                  </SatinPanel>
                </>
              )}
            </div>

            {/* Footer / Navigation */}
            <div className="sticky bottom-0 bg-[#0A1829] border-t border-[#445E77] p-4 flex items-center justify-between gap-2">
              {step > 1 ? (
                <SatinButton variant="ghost" disabled={submitting} onClick={prevStep} className="min-h-[44px]">
                  <ChevronLeft className="w-4 h-4" /> Back
                </SatinButton>
              ) : (
                <div />
              )}

              {step < 4 ? (
                <SatinButton
                  variant="primary"
                  disabled={nextDisabled}
                  onClick={nextStep}
                  className="min-h-[44px] px-6"
                >
                  Next <ChevronRight className="w-4 h-4" />
                </SatinButton>
              ) : (
                <SatinButton
                  variant="primary"
                  onClick={handleSubmit}
                  disabled={submitting || !step4Ready}
                  className="min-h-[44px] px-5"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  {submitting ? 'Processing Payment...' : 'Confirm Payment & Create Account'}
                </SatinButton>
              )}
            </div>
          </>
        )}
      </SatinDialog>

      <IdCaptureModal
        isOpen={showIdCapture}
        idType={form.id_type}
        onClose={() => setShowIdCapture(false)}
        onComplete={({ fields, meta, source, idImages, portraitPhotoUrl, portraitQuality: capturedPortraitQuality, frontFields }) => {
          if (idImages?.back) playBackCaptureChime();
          else if (idImages?.front) playFrontCaptureChime();
          const hasReadFields = readIdFieldEntries(fields).some(([key]) => key !== 'id_type');
          const hasCompleteIdentity = missingIdScanFields(fields).length === 0;
          recordScannerTelemetryEvent({
            success: hasReadFields && hasCompleteIdentity,
            method: meta?.source === 'mrz' ? 'mrz' : (meta?.source === 'face' ? 'ocr' : 'barcode'),
            scanner_type: source === 'camera' ? 'camera' : 'hid_wedge',
            ...(!hasReadFields ? { error_code: 'no_fields_read' } : {}),
            ...(hasReadFields && !hasCompleteIdentity ? { error_code: 'partial_id_read' } : {}),
          });
          applyIdFields(
            fields,
            meta,
            source,
            idImages,
            {
              portraitPhotoUrl: portraitPhotoUrl || null,
              portraitQuality: capturedPortraitQuality || null,
              frontFields: frontFields || null,
              isBarcode: source === 'camera' && meta?.source !== 'face' && hasReadFields,
            },
          );
        }}
        onUseHardwareScanner={() => setWedgeOpen(true)}
        onReleaseFaceReader={releaseFaceReader}
      />
    </div>
  );
}
