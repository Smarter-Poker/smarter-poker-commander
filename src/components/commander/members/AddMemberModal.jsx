/**
 * Add Member Modal - Multi-step registration flow (local override on Satin primitives).
 *
 * ID capture enters the app here, so both fallbacks are registered here.
 * The imports are side effects on purpose: registration must happen before
 * IdCaptureModal tries to read a card. Both engines load lazily on failure:
 *   - PDF417, when the browser has no native barcode decoder (every iPad).
 *   - Card face OCR, when the barcode itself will not scan on a worn card.
 *
 * The vendored twin (vendor/commander-shared/src/components/commander/members/AddMemberModal.jsx)
 * stays untouched (CLAUDE.md 3.5); this local override adds optional Smarter.Poker
 * Player Account linking on Step 2 and builds every control on Satin primitives.
 */
import '../../../lib/idscan/registerPdf417Fallback';
import '../../../lib/idscan/registerFaceReader';
import { releaseFaceReader } from '../../../lib/idscan/registerFaceReader';

import { useState, useRef, useCallback, useEffect } from 'react';
import {
  X, Camera, User, CreditCard, MapPin, Phone, Mail, Calendar,
  FileText, Shield, ChevronRight, ChevronLeft, Check, AlertCircle, Loader2,
  ScanLine, Keyboard, ShieldCheck, Link2, Search, UserCheck, Usb, Unplug,
} from 'lucide-react';
import { useFormExitGuard, useFormViewport } from '@smarter-poker/commander-shared/hooks/useFormExitGuard';
import IdCaptureModal from '@smarter-poker/commander-shared/components/commander/members/IdCaptureModal';
import { parseAamva, looksLikeAamva, ageOn, isExpired } from '@smarter-poker/commander-shared/lib/idscan/aamva.mjs';
import { decodePdf417FromCandidates } from '@smarter-poker/commander-shared/lib/idscan/pdf417.mjs';
import { readLicenceFace, hasFaceReader } from '@smarter-poker/commander-shared/lib/idscan/licenceFace.mjs';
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
  renderM280FrameToCanvases,
  decodeM280FlatbedFrame,
  getSharedFlatbedScanner,
} from '@smarter-poker/commander-shared/lib/idscan/m280Flatbed.mjs';
import {
  encodeEphemeralIdCanvas,
  isValidIdImagePayload,
} from '@smarter-poker/commander-shared/lib/idscan/ephemeralIdImage.mjs';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';

const SCANNER_BAUD_PREF_KEY = 'commander_id_scanner_baud';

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

const ID_TYPES = [
  { value: 'drivers_license', label: "Driver's License" },
  { value: 'state_id', label: 'State ID' },
  { value: 'passport', label: 'Passport' },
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

const TIERS = [
  { value: 'standard', label: 'No Plan', desc: 'Sell A Plan At The Cashier', color: '#BDD0E2' },
  { value: 'daily', label: 'Daily', desc: 'Single-Day Access Pass', color: '#F2F7FF' },
  { value: 'weekly', label: 'Weekly', desc: '7-Day Membership', color: '#F2F7FF' },
  { value: 'monthly', label: 'Monthly', desc: '30-Day Membership', color: '#F2F7FF' },
  { value: 'yearly', label: 'Yearly', desc: 'Full Year Membership', color: '#F2F7FF' },
];

function profileDisplayName(profile) {
  if (!profile) return 'Smarter.Poker Player';
  return profile.display_name || profile.full_name || profile.username || 'Smarter.Poker Player';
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
  membership_tier: 'standard',
  notes: '',
  photo_url: '',
};

export default function AddMemberModal({
  isOpen,
  onClose,
  onSubmit,
  venueId,
  initialIdData = null,
  initialOpenScanner = false,
}) {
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
  const flatbedDecodingRef = useRef(false);
  const [flatbedError, setFlatbedError] = useState('');
  const [pingingSlot, setPingingSlot] = useState(false);
  const [idImagesAttached, setIdImagesAttached] = useState({ front: false, back: false });
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const wedgeRef = useRef(null);
  const wedgeTimerRef = useRef(null);
  const serialRef = useRef(null);
  const flatbedRef = useRef(null);
  const appliedInitialIdRef = useRef(null);
  // In-memory only (never persisted to device storage). Cleared on Clear,
  // modal close, unmount, and immediately after private club database upload.
  const pendingIdImagesRef = useRef(null);

  const [form, setForm] = useState(EMPTY_FORM);
  const formRef = useRef(EMPTY_FORM);
  formRef.current = form;
  const [selectedProfile, setSelectedProfile] = useState(null);
  const [profileQuery, setProfileQuery] = useState('');
  const [profileResults, setProfileResults] = useState([]);
  const [profileSearching, setProfileSearching] = useState(false);
  const [profileSearchError, setProfileSearchError] = useState('');
  const saving = useRef(false);
  const requestId = useRef(null);
  const dirty = Boolean(selectedProfile)
    || Object.keys(EMPTY_FORM).some((key) => form[key] !== EMPTY_FORM[key])
    || idImagesAttached.front
    || idImagesAttached.back;
  const canLeave = useFormExitGuard(isOpen && dirty, isOpen && submitting);
  const overlay = useFormViewport(isOpen);

  const clearPendingIdImages = useCallback(() => {
    pendingIdImagesRef.current = null;
    setIdImagesAttached({ front: false, back: false });
  }, []);

  useEffect(() => {
    return () => {
      pendingIdImagesRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isOpen || step !== 2) return undefined;
    const trimmed = profileQuery.trim();
    if (trimmed.length < 2) {
      setProfileResults([]);
      setProfileSearchError('');
      setProfileSearching(false);
      return undefined;
    }
    const controller = new AbortController();
    let active = true;
    const timer = setTimeout(async () => {
      setProfileSearching(true);
      setProfileSearchError('');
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
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [isOpen, step, profileQuery, venueId]);

  const updateForm = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setError('');
  };

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setShowCamera(false);
  }, []);

  const startCamera = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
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
    canvas.width = videoRef.current.videoWidth;
    canvas.height = videoRef.current.videoHeight;
    canvas.getContext('2d').drawImage(videoRef.current, 0, 0);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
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

  const applyIdFields = useCallback((fields, meta, source, idImages = null) => {
    const attachedNow = attachPendingIdImages(idImages);
    const incomingEntries = fields && typeof fields === 'object'
      ? Object.entries(fields).filter(([key, val]) => (key in EMPTY_FORM) && val !== '' && val !== null && val !== undefined)
      : [];
    if (!incomingEntries.length) {
      setIdSource(source || null);
      setIdNotice({
        tone: attachedNow ? 'ok' : 'warn',
        text: attachedNow
          ? 'ID Images Attached For Club Database Only. Enter Member Details Below.'
          : 'No Details Could Be Read. Enter Them By Hand Below.',
      });
      return;
    }
    const currentForm = formRef.current || EMPTY_FORM;
    setForm((prev) => {
      const next = { ...prev };
      for (const [key, value] of Object.entries(fields)) {
        if (!(key in next)) continue;
        const current = String(next[key] || '').trim();
        const untouched = !current || current === FIELD_DEFAULTS[key];
        if (untouched) next[key] = value;
      }
      return next;
    });
    let populatedCount = 0;
    let keptCount = 0;
    for (const [key] of incomingEntries) {
      const current = String(currentForm[key] || '').trim();
      const untouched = !current || current === FIELD_DEFAULTS[key];
      if (untouched) populatedCount += 1;
      else keptCount += 1;
    }
    setIdSource(source);
    setError('');

    const age = ageOn(fields.date_of_birth);
    const expired = isExpired(fields.id_expiry);
    const flags = [];
    if (expired) flags.push(`This ID Expired On ${fields.id_expiry}`);
    if (age != null && age < 21) flags.push(`Member Is ${age} Years Old`);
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

  const processScannerPayload = useCallback((rawValue) => {
    if (!looksLikeAamva(rawValue)) return false;
    const record = parseAamva(rawValue);
    if (!record.ok) {
      setIdNotice({ tone: 'warn', text: 'That Scan Could Not Be Read As An ID.' });
      return false;
    }
    applyIdFields(record.fields, record.meta, 'scanner');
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

  useEffect(() => {
    if (!isOpen) {
      appliedInitialIdRef.current = null;
      clearPendingIdImages();
      return;
    }
    if (initialOpenScanner) setWedgeOpen(true);
    if (initialIdData && initialIdData.fields && appliedInitialIdRef.current !== initialIdData) {
      appliedInitialIdRef.current = initialIdData;
      applyIdFields(
        initialIdData.fields,
        initialIdData.meta || {},
        initialIdData.source || 'scanner',
        initialIdData.idImages || null,
      );
    }
  }, [isOpen, initialIdData, initialOpenScanner, applyIdFields, clearPendingIdImages]);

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
          setIdNotice({
            tone: 'warn',
            text: info.suggestion || 'Scanner Data Received But Not Recognized As An ID. Check Baud Rate Or Try Again.',
          });
          return;
        }
        processScannerPayload(payload);
      },
      onStatusChange: (next) => {
        setSerialState(next);
        if (next.baudRate) setSerialBaudRate(next.baudRate);
        if (next.status === 'connected') setSerialError('');
      },
      onError: (msg) => {
        setSerialError(msg);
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
    const flatbed = flatbedRef.current || getSharedFlatbedScanner();
    if (!flatbed || flatbedDecodingRef.current) return;
    flatbedDecodingRef.current = true;
    setFlatbedDecoding(true);
    setFlatbedError('');
    setIdNotice(null);
    let rgbaSnapshot = null;
    try {
      const frame = await flatbed.captureRawFrame();
      if (!frame || !frame.ok) {
        if (frame && !frame.busy && frame.error) setFlatbedError(frame.error);
        return;
      }
      // Snapshot pixels before decodeM280FlatbedFrame zeros frame.rgba on dispose
      // so a successful scan can encode the cropped image for private club DB storage.
      rgbaSnapshot = frame.rgba ? new Uint8ClampedArray(frame.rgba) : null;
      const decoded = await decodeM280FlatbedFrame(frame, {
        decodePdf417FromCandidates,
        parseAamva,
        readLicenceFace,
        hasFaceReader,
      });
      if (!decoded.ok) {
        setIdNotice({
          tone: 'warn',
          text: 'No ID Detected On Flatbed Glass - Place Front Or Back Of ID Face-Down On The Glass And Click Scan.',
        });
        return;
      }
      let flatbedImages = null;
      if (rgbaSnapshot && frame.width > 0 && frame.height > 0) {
        const rendered = renderM280FrameToCanvases(
          rgbaSnapshot,
          frame.width,
          frame.height,
          frame.info,
        );
        if (rendered) {
          try {
            const encoded = encodeEphemeralIdCanvas(rendered.croppedCanvas);
            if (encoded) {
              const sideKey = (decoded.via === 'face' || decoded.mode === 'face') ? 'front' : 'back';
              flatbedImages = { [sideKey]: encoded };
            }
          } finally {
            rendered.dispose();
          }
        }
      }
      applyIdFields(decoded.fields, decoded.meta || {}, 'scanner', flatbedImages);
    } finally {
      flatbedDecodingRef.current = false;
      setFlatbedDecoding(false);
      if (rgbaSnapshot) {
        try { rgbaSnapshot.fill(0); } catch (_err) { /* ignore */ }
      }
    }
  }, [applyIdFields]);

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
      },
      onCaptureButton: () => {
        handleScanFlatbed();
      },
    });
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

  const validateStep = (s) => {
    if (s === 1) {
      if (!form.first_name.trim() || !form.last_name.trim()) {
        setError('First And Last Name Are Required');
        return false;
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
    setStep((prev) => Math.max(prev - 1, 1));
    setError('');
  };

  const resetAndClose = useCallback(() => {
    requestId.current = null;
    stopCamera();
    clearPendingIdImages();
    if (wedgeTimerRef.current) {
      clearTimeout(wedgeTimerRef.current);
      wedgeTimerRef.current = null;
    }
    setShowIdCapture(false);
    setWedgeOpen(false);
    setIdNotice(null);
    setIdSource(null);
    setSerialError('');
    if (wedgeRef.current) wedgeRef.current.value = '';
    setStep(1);
    setForm(EMPTY_FORM);
    setSelectedProfile(null);
    setProfileQuery('');
    setProfileResults([]);
    setProfileSearching(false);
    setProfileSearchError('');
    setError('');
    onClose();
  }, [stopCamera, clearPendingIdImages, onClose]);

  const handleClose = useCallback(() => {
    if (!saving.current && canLeave()) resetAndClose();
  }, [canLeave, resetAndClose]);

  const handleSubmit = async () => {
    if (saving.current) return;
    saving.current = true;
    setSubmitting(true);
    setError('');

    try {
      requestId.current ??= window.crypto.randomUUID();
      const res = await commanderFetch('/api/commander/members', {
        method: 'POST',
        headers: { 'Idempotency-Key': requestId.current },
        body: JSON.stringify({
          venue_id: venueId,
          first_name: form.first_name.trim(),
          last_name: form.last_name.trim(),
          date_of_birth: sanitizeDateField(form.date_of_birth),
          id_type: form.id_type,
          id_number: form.id_number.trim() || null,
          id_state: form.id_state || null,
          id_expiry: sanitizeDateField(form.id_expiry),
          email: form.email.trim() || null,
          phone: form.phone.trim() || null,
          photo_url: form.photo_url || null,
          address: {
            street: form.address_street.trim(),
            city: form.address_city.trim(),
            state: form.address_state,
            zip: form.address_zip.trim(),
          },
          membership_tier: form.membership_tier,
          notes: form.notes.trim() || null,
          ...(selectedProfile?.id ? { user_id: selectedProfile.id } : {}),
        }),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.success) {
        throw new Error(extractError(data, `Failed To Create Member (${res.status})`));
      }

      if (data.duplicate) {
        throw new Error(extractError(data, 'Member Already Exists'));
      }

      const payload = apiData(data);
      if (!payload.member) {
        throw new Error('Failed To Create Member');
      }

      let createdMember = payload.member;
      const pendingImages = pendingIdImagesRef.current;
      if (pendingImages && (pendingImages.front || pendingImages.back) && createdMember.id) {
        try {
          const imgRes = await commanderFetch(
            `/api/commander/members/${encodeURIComponent(createdMember.id)}/id-images`,
            {
              method: 'POST',
              body: JSON.stringify(pendingImages),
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
            if (metaSource.id_images_captured_at !== undefined) {
              mergedMeta.id_images_captured_at = metaSource.id_images_captured_at;
            }
            createdMember = { ...createdMember, ...mergedMeta };
          } else {
            const uploadErr = extractError(imgJson, `ID Image Upload Failed (${imgRes.status})`);
            console.warn('[AddMemberModal] Private ID image upload failed:', uploadErr);
            createdMember = {
              ...createdMember,
              id_images_upload_warning: `Member Created, But ID Images Could Not Be Saved (${uploadErr}).`,
            };
          }
        } catch (imgErr) {
          const uploadErr = imgErr?.message || 'Network Error';
          console.warn('[AddMemberModal] Private ID image upload error:', uploadErr);
          createdMember = {
            ...createdMember,
            id_images_upload_warning: `Member Created, But ID Images Could Not Be Saved (${uploadErr}).`,
          };
        } finally {
          pendingIdImagesRef.current = null;
          setIdImagesAttached({ front: false, back: false });
        }
      }

      onSubmit?.(createdMember);
      resetAndClose();
    } catch (err) {
      setError(err?.message || 'Failed To Create Member');
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (!isOpen || showIdCapture) return undefined;
    function onKey(event) {
      if (event.key === 'Escape' && !event.defaultPrevented) handleClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, showIdCapture, handleClose]);

  const idImagesStatus = idImagesAttached.front && idImagesAttached.back
    ? 'Front & Back'
    : idImagesAttached.front
      ? 'Front Only'
      : 'Back Only';

  if (!isOpen) return null;

  return (
    <div ref={overlay} className="fixed inset-0 z-50">
      <SatinDialog
        id="add-member-modal"
        open={isOpen}
        onDismiss={handleClose}
        label="New Club Member"
        className="!absolute !inset-0 !z-0 !p-2"
        sheetClassName="!max-w-lg !p-0 !max-h-full overflow-y-auto"
      >
        {/* Header */}
        <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] p-4 flex items-center justify-between z-10">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-full flex items-center justify-center">
              <User className="w-5 h-5 text-[#F2F7FF]" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-[#F2F7FF]">New Club Member</h2>
              <p className="text-xs text-[#BDD0E2]">Step {step} Of 4</p>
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

              {/* ID capture: camera or hardware scanner, both optional */}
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

                {(flatbedState.status === 'connected' || flatbedState.status === 'scanning') && !wedgeOpen && (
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
                      {flatbedState.status === 'scanning'
                        ? 'Scanning...'
                        : flatbedDecoding
                          ? 'Reading ID...'
                          : 'Scan ID On Flatbed'}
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
                              {flatbedState.status === 'scanning'
                                ? 'Scanning Flatbed...'
                                : flatbedDecoding
                                  ? 'Reading ID...'
                                  : 'Scan ID On Flatbed'}
                            </SatinButton>
                            <p className="text-xs text-[#9FB3C8]">
                              Place Front Or Back Of ID Face-Down On The Glass, Then Click Scan Or Press The Scanner Button.
                            </p>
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

                <div className="border-t border-[#445E77] pt-3">
                  {showCamera ? (
                    <div className="space-y-3">
                      <video ref={videoRef} autoPlay playsInline className="w-full rounded-lg bg-black" />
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
                    <div className="text-center space-y-2">
                      <img src={form.photo_url} alt="Member" className="w-32 h-32 object-cover rounded-full mx-auto" />
                      <SatinButton variant="ghost" size="sm" onClick={() => updateForm('photo_url', '')}>
                        Remove Photo
                      </SatinButton>
                    </div>
                  ) : (
                    <SatinButton variant="ghost" onClick={startCamera} className="w-full min-h-[44px]">
                      <Camera className="w-4 h-4" />
                      Take Member Photo
                      <span className="text-xs text-[#9FB3C8]">- Optional</span>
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
                  <Calendar className="w-3 h-3" /> Date Of Birth
                </label>
                <input
                  type="date"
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

          {/* Step 2: Contact, Address & Optional Smarter.Poker Account Link */}
          {step === 2 && (
            <>
              <p className="text-sm text-[#BDD0E2] font-medium">Contact Information</p>

              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                  <Mail className="w-3 h-3" /> Email
                </label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => updateForm('email', e.target.value)}
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                  placeholder="john@example.com"
                />
              </div>

              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                  <Phone className="w-3 h-3" /> Phone
                </label>
                <input
                  type="tel"
                  value={form.phone}
                  onChange={(e) => updateForm('phone', e.target.value)}
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                  placeholder="(555) 123-4567"
                />
              </div>

              <p className="text-sm text-[#BDD0E2] font-medium mt-4 flex items-center gap-1">
                <MapPin className="w-3 h-3" /> Address
              </p>

              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1">Street</label>
                <input
                  type="text"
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
                    maxLength={10}
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                  <FileText className="w-3 h-3" /> Notes
                </label>
                <textarea
                  value={form.notes}
                  onChange={(e) => updateForm('notes', e.target.value)}
                  className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none resize-none"
                  rows={2}
                  placeholder="Optional Notes About This Member..."
                />
              </div>

              {/* Optional Smarter.Poker Player Account Link */}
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
                  Link Now For Push Alerts, Waitlist Updates, And Player Rewards.
                </p>

                {selectedProfile ? (
                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#132A42] border border-[#1054AE]/60">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[#F2F7FF] truncate flex items-center gap-1.5">
                        <UserCheck className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0" />
                        <span>{profileDisplayName(selectedProfile)}</span>
                      </p>
                      <p className="text-[11px] text-[#BDD0E2] truncate">
                        {selectedProfile.username ? `@${selectedProfile.username} · ` : ''}
                        ID {String(selectedProfile.id).slice(0, 8)}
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
                        placeholder="Search By Username, Display Name, Or Account ID..."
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
                    {!profileSearching && !profileSearchError && profileQuery.trim().length >= 2 && profileResults.length === 0 && (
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
                                  {p.username ? `@${p.username} · ` : ''}
                                  {String(p.id).slice(0, 8)}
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

          {/* Step 3: Membership Tier */}
          {step === 3 && (
            <>
              <p className="text-sm text-[#BDD0E2] font-medium flex items-center gap-1">
                <Shield className="w-3 h-3" /> Select Membership Tier
              </p>

              <div className="space-y-3">
                {TIERS.map((tier) => {
                  const selected = form.membership_tier === tier.value;
                  return (
                    <SatinButton
                      key={tier.value}
                      variant="card"
                      pressed={selected}
                      onClick={() => updateForm('membership_tier', tier.value)}
                      className="w-full p-4"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                            selected ? 'border-[#1054AE] bg-[#0C55C0]' : 'border-[#9FB3C8]'
                          }`}>
                            {selected && <Check className="w-3 h-3 text-white" />}
                          </div>
                          <div>
                            <div className="font-semibold text-[#F2F7FF]">{tier.label}</div>
                            <div className="text-xs text-[#BDD0E2]">{tier.desc}</div>
                          </div>
                        </div>
                        <div className="w-3 h-3 rounded-full" style={{ backgroundColor: tier.color }} />
                      </div>
                    </SatinButton>
                  );
                })}
              </div>
            </>
          )}

          {/* Step 4: Review & Confirm */}
          {step === 4 && (
            <>
              <p className="text-sm text-[#BDD0E2] font-medium">Review Member Information</p>

              <SatinPanel depth="inset" className="p-4 space-y-3">
                {form.photo_url && (
                  <div className="text-center">
                    <img src={form.photo_url} alt="Member" className="w-24 h-24 object-cover rounded-full mx-auto border-2 border-[#445E77]" />
                  </div>
                )}

                <div className="text-center">
                  <h3 className="text-xl font-bold text-[#F2F7FF]">{form.first_name} {form.last_name}</h3>
                  <span
                    className="inline-block mt-1 px-3 py-1 rounded-full text-xs font-medium"
                    style={{
                      backgroundColor: `${TIERS.find((t) => t.value === form.membership_tier)?.color || '#BDD0E2'}20`,
                      color: TIERS.find((t) => t.value === form.membership_tier)?.color || '#BDD0E2',
                    }}
                  >
                    {TIERS.find((t) => t.value === form.membership_tier)?.label} Member
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-sm">
                  {form.date_of_birth && (
                    <div><span className="text-[#9FB3C8]">DOB:</span> <span className="text-[#F2F7FF]">{form.date_of_birth}</span></div>
                  )}
                  {form.id_number && (
                    <div><span className="text-[#9FB3C8]">ID:</span> <span className="text-[#F2F7FF]">{form.id_number}</span></div>
                  )}
                  {form.email && (
                    <div><span className="text-[#9FB3C8]">Email:</span> <span className="text-[#F2F7FF]">{form.email}</span></div>
                  )}
                  {form.phone && (
                    <div><span className="text-[#9FB3C8]">Phone:</span> <span className="text-[#F2F7FF]">{form.phone}</span></div>
                  )}
                  {form.address_city && (
                    <div className="col-span-2">
                      <span className="text-[#9FB3C8]">Address:</span>{' '}
                      <span className="text-[#F2F7FF]">
                        {form.address_street}{form.address_street && ', '}{form.address_city}, {form.address_state} {form.address_zip}
                      </span>
                    </div>
                  )}
                  {selectedProfile && (
                    <div className="col-span-2">
                      <span className="text-[#9FB3C8]">Player Account:</span>{' '}
                      <span className="text-[#F2F7FF] font-medium">
                        {profileDisplayName(selectedProfile)}{selectedProfile.username ? ` (@${selectedProfile.username})` : ''}
                      </span>
                    </div>
                  )}
                </div>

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
            </>
          )}
        </div>

        {/* Footer / Navigation */}
        <div className="sticky bottom-0 bg-[#0A1829] border-t border-[#445E77] p-4 flex items-center justify-between">
          {step > 1 ? (
            <SatinButton variant="ghost" disabled={submitting} onClick={prevStep} className="min-h-[44px]">
              <ChevronLeft className="w-4 h-4" /> Back
            </SatinButton>
          ) : (
            <div />
          )}

          {step < 4 ? (
            <SatinButton variant="primary" onClick={nextStep} className="min-h-[44px] px-6">
              Next <ChevronRight className="w-4 h-4" />
            </SatinButton>
          ) : (
            <SatinButton variant="primary" onClick={handleSubmit} disabled={submitting} className="min-h-[44px] px-6">
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
              {submitting ? 'Saving…' : 'Create Member'}
            </SatinButton>
          )}
        </div>
      </SatinDialog>

      <IdCaptureModal
        isOpen={showIdCapture}
        onClose={() => setShowIdCapture(false)}
        onComplete={({ fields, meta, source, idImages }) => applyIdFields(fields, meta, source, idImages)}
        onUseHardwareScanner={() => setWedgeOpen(true)}
        onReleaseFaceReader={releaseFaceReader}
      />
    </div>
  );
}
