/**
 * Add Member Modal - Multi-step registration flow
 * Step 1: ID Scan / Manual Entry (name, DOB, ID info)
 * Step 2: Contact & Address
 * Step 3: Membership tier selection
 * Step 4: Review & Confirm
 * 
 * NO EMOJIS - Lucide icons only (per /no-emoji-commander)
 */
import { useState, useRef, useCallback, useEffect } from 'react';
import {
    X, Camera, User, CreditCard, MapPin, Phone, Mail, Calendar,
    FileText, Shield, ChevronRight, ChevronLeft, Check, AlertCircle, Loader2,
    ScanLine, Keyboard, ShieldCheck, Usb, Unplug
} from 'lucide-react';
import { useFormExitGuard, useFormViewport } from '../../../hooks/useFormExitGuard';
import IdCaptureModal from './IdCaptureModal';
import { parseAamva, looksLikeAamva, ageOn, isExpired } from '../../../lib/idscan/aamva.mjs';
import { decodePdf417FromCandidates } from '../../../lib/idscan/pdf417.mjs';
import { readLicenceFace, hasFaceReader } from '../../../lib/idscan/licenceFace.mjs';
import {
    SUPPORTED_BAUD_RATES,
    DEFAULT_BAUD_RATE,
    isWebSerialSupported,
    normalizeBaudRate,
    diagnoseRawScanPayload,
    getSharedSerialScanner,
} from '../../../lib/idscan/serialScanner.mjs';
import {
    isWebUsbSupported,
    renderM280FrameToCanvases,
    decodeM280FlatbedFrame,
    getSharedFlatbedScanner,
} from '../../../lib/idscan/m280Flatbed.mjs';
import {
    encodeEphemeralIdCanvas,
    encodeIdPortraitPhoto,
    isValidIdImagePayload,
} from '../../../lib/idscan/ephemeralIdImage.mjs';
import { commanderFetch } from '../../../lib/commander/commanderFetch';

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

// Values the form starts with because a control needs one, not because a
// member of staff picked them. A scan is allowed to replace these.
const FIELD_DEFAULTS = {
    id_type: 'drivers_license',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function isValidEmail(value) {
    return EMAIL_RE.test(String(value || '').trim());
}

function phoneDigits(value) {
    return String(value || '').replace(/\D/g, '');
}

function isValidPhone(value) {
    return phoneDigits(value).length >= 10;
}

function formatPlanAmount(amount) {
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

function getPlanPriceInfo(plan) {
    if (!plan || typeof plan !== 'object') return null;
    const tier = String(plan.tier || '').trim().toLowerCase();
    const intervals = [
        { key: 'price_daily', tier: 'daily', suffix: '/ Day' },
        { key: 'price_weekly', tier: 'weekly', suffix: '/ Week' },
        { key: 'price_monthly', tier: 'monthly', suffix: '/ Month' },
        { key: 'price_yearly', tier: 'yearly', suffix: '/ Year' },
    ];
    const matching = intervals.find((item) => item.tier === tier);
    if (matching && Number(plan[matching.key]) > 0) {
        const formatted = formatPlanAmount(plan[matching.key]);
        if (formatted) return { amount: Number(plan[matching.key]), label: `${formatted} ${matching.suffix}` };
    }
    for (const item of intervals) {
        if (Number(plan[item.key]) > 0) {
            const formatted = formatPlanAmount(plan[item.key]);
            if (formatted) return { amount: Number(plan[item.key]), label: `${formatted} ${item.suffix}` };
        }
    }
    return null;
}

function normalizeActivePricedPlans(rawPlans) {
    if (!Array.isArray(rawPlans)) return [];
    return rawPlans
        .filter((plan) => {
            if (!plan || typeof plan !== 'object') return false;
            if (plan.is_active === false) return false;
            const tier = String(plan.tier || '').trim().toLowerCase();
            if (!tier || tier === 'standard') return false;
            return getPlanPriceInfo(plan) !== null;
        })
        .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0))
        .map((plan) => {
            const tier = String(plan.tier || '').trim().toLowerCase();
            const price = getPlanPriceInfo(plan);
            return {
                id: plan.id || tier,
                tier,
                name: String(plan.name || tier).trim(),
                description: String(plan.description || '').trim(),
                priceAmount: price.amount,
                priceLabel: price.label,
            };
        });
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
    venueId,
    initialIdData = null,
    initialOpenScanner = false,
}) {
    const [step, setStep] = useState(1);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [showCamera, setShowCamera] = useState(false);
    const [showIdCapture, setShowIdCapture] = useState(false);
    const [idSource, setIdSource] = useState(null);   // 'camera' | 'scanner'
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
    const [flatbedSidesScanned, setFlatbedSidesScanned] = useState({ front: false, back: false });
    const [pingingSlot, setPingingSlot] = useState(false);
    const [idImagesAttached, setIdImagesAttached] = useState({ front: false, back: false });
    const [activePlans, setActivePlans] = useState([]);
    const [plansLoading, setPlansLoading] = useState(false);
    const [plansError, setPlansError] = useState('');
    const [plansReloadKey, setPlansReloadKey] = useState(0);
    const videoRef = useRef(null);
    const streamRef = useRef(null);
    const wedgeRef = useRef(null);
    const wedgeTimerRef = useRef(null);
    const serialRef = useRef(null);
    const flatbedRef = useRef(null);
    // In-memory only (never persisted to device storage). Cleared on close,
    // Clear button, unmount, and immediately after private club DB upload.
    const pendingIdImagesRef = useRef(null);

    const [form, setForm] = useState(EMPTY_FORM);
    const formRef = useRef(EMPTY_FORM);
    formRef.current = form;
    const saving = useRef(false);
    const requestId = useRef(null);
    const dirty = Object.keys(EMPTY_FORM).some(key => form[key] !== EMPTY_FORM[key])
        || idImagesAttached.front
        || idImagesAttached.back;
    const canLeave = useFormExitGuard(isOpen && dirty, isOpen && submitting);
    const overlay = useFormViewport(isOpen);

    const clearPendingIdImages = useCallback(() => {
        pendingIdImagesRef.current = null;
        setIdImagesAttached({ front: false, back: false });
        setFlatbedSidesScanned({ front: false, back: false });
    }, []);

    const mountedRef = useRef(true);

    useEffect(() => {
        return () => {
            pendingIdImagesRef.current = null;
        };
    }, []);

    const updateForm = (field, value) => {
        setForm(prev => ({ ...prev, [field]: value }));
        setError('');
    };

    const stopCamera = useCallback(() => {
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => t.stop());
            streamRef.current = null;
        }
        if (videoRef.current) {
            videoRef.current.srcObject = null;
        }
        setShowCamera(false);
    }, []);

    // Stop active camera tracks cleanly on unmount so hardware camera LED never stays active.
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(t => t.stop());
                streamRef.current = null;
            }
            if (videoRef.current) {
                videoRef.current.srcObject = null;
            }
        };
    }, []);

    // Bind MediaStream to <video> after showCamera mounts the element (fixes mount race).
    useEffect(() => {
        if (!showCamera) return;
        const video = videoRef.current;
        const stream = streamRef.current;
        if (video && stream && video.srcObject !== stream) {
            video.srcObject = stream;
            if (typeof video.play === 'function') {
                video.play().catch(() => {});
            }
        }
    }, [showCamera]);

    // Camera for ID scanning / photo capture
    const startCamera = useCallback(async () => {
        try {
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(t => t.stop());
                streamRef.current = null;
            }
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }
            });
            if (!mountedRef.current) {
                stream.getTracks().forEach(t => t.stop());
                return;
            }
            streamRef.current = stream;
            if (videoRef.current) {
                videoRef.current.srcObject = stream;
            }
            setShowCamera(true);
        } catch (err) {
            console.warn('Camera error:', err);
            if (mountedRef.current) {
                setError('Camera Access Denied. Please Enter Information Manually.');
            }
        }
    }, []);

    const capturePhoto = useCallback(() => {
        const video = videoRef.current;
        if (!video || !video.videoWidth || !video.videoHeight) return;
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d').drawImage(video, 0, 0);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
        canvas.width = 0;
        canvas.height = 0;
        updateForm('photo_url', dataUrl);
        stopCamera();
    }, [stopCamera]);

    // ── ID capture ──────────────────────────────────────────────────────────
    // Two paths, one parser. A tablet camera reads the PDF417 barcode on the
    // back of the licence; a hardware ID scanner types the identical AAMVA
    // payload into the field below. Both arrive here as parsed fields.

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

    const applyIdFields = useCallback((fields, meta, source, idImages = null, optionsOrPortrait = null) => {
        const options = isPlainObject(optionsOrPortrait)
            ? optionsOrPortrait
            : { portraitPhotoUrl: optionsOrPortrait };
        const attachedNow = attachPendingIdImages(idImages);
        const rawPortrait = options.portraitPhotoUrl;
        const validPortrait = typeof rawPortrait === 'string' && rawPortrait.trim() ? rawPortrait.trim() : '';
        const authoritativeBarcode = Boolean(options.isBarcode);
        const scannedSide = options.flatbedSide || null;

        if (scannedSide === 'front' || scannedSide === 'back') {
            setFlatbedSidesScanned((prev) => ({ ...prev, [scannedSide]: true }));
        }

        const incomingEntries = fields && typeof fields === 'object'
            ? Object.entries(fields).filter(([key, val]) => (key in EMPTY_FORM) && val !== '' && val !== null && val !== undefined)
            : [];
        if (!incomingEntries.length) {
            if (validPortrait) {
                setForm((prev) => (String(prev.photo_url || '').trim() ? prev : { ...prev, photo_url: validPortrait }));
            }
            setIdSource(source || null);
            setIdNotice({
                tone: (attachedNow || validPortrait) ? 'ok' : 'warn',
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
                // Upgrade OCR fields with authoritative AAMVA barcode values (especially id_number)
                if (untouched || (authoritativeBarcode && (key === 'id_number' || key === 'date_of_birth' || key === 'id_expiry' || key === 'id_state'))) {
                    next[key] = value;
                }
            }
            if (validPortrait && !String(next.photo_url || '').trim()) {
                next.photo_url = validPortrait;
            }
            return next;
        });
        let populatedCount = 0;
        let keptCount = 0;
        for (const [key] of incomingEntries) {
            const current = String(currentForm[key] || '').trim();
            const untouched = !current || current === FIELD_DEFAULTS[key];
            if (untouched || (authoritativeBarcode && (key === 'id_number' || key === 'date_of_birth' || key === 'id_expiry' || key === 'id_state'))) {
                populatedCount += 1;
            } else {
                keptCount += 1;
            }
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
        applyIdFields(record.fields, record.meta, 'scanner', null, { isBarcode: true, flatbedSide: 'back' });
        return true;
    }, [applyIdFields]);

    /**
     * Keyboard-wedge ID scanners behave like a very fast typist and finish with
     * a return. Wait for a brief idle pause (180ms) after the last keystroke so
     * slower readers finish typing the entire record before parsing, then clear
     * the field immediately so raw ID text never lingers in the DOM.
     */
    const handleWedgeInput = useCallback((value) => {
        if (wedgeTimerRef.current) {
            clearTimeout(wedgeTimerRef.current);
            wedgeTimerRef.current = null;
        }
        if (!value || value.length < 18) return false;
        const tryParse = (candidate) => {
            if (!looksLikeAamva(candidate)) return false;
            const ok = processScannerPayload(candidate);
            if (ok) {
                if (wedgeRef.current) wedgeRef.current.value = '';
                setWedgeOpen(false);
            }
            return ok;
        };
        // Complete records sent in one paste or ending with a newline + enough fields parse right away;
        // otherwise wait 180ms for the rest of the wedge burst to land.
        wedgeTimerRef.current = setTimeout(() => {
            wedgeTimerRef.current = null;
            const current = wedgeRef.current ? wedgeRef.current.value : value;
            if (!current) return;
            tryParse(current);
        }, 180);
        return false;
    }, [processScannerPayload]);

    useEffect(() => {
        if (wedgeOpen && wedgeRef.current) wedgeRef.current.focus();
    }, [wedgeOpen]);

    // Pre-fill scanned ID fields when opened directly from a Members-page USB scan,
    // or expand the scanner controls when opened from a "Connect Scanner" prompt.
    const appliedInitialIdRef = useRef(null);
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
                {
                    portraitPhotoUrl: initialIdData.portraitPhotoUrl || null,
                    flatbedSide: initialIdData.flatbedSide || null,
                    isBarcode: initialIdData.flatbedSide === 'back' || Boolean(initialIdData.isBarcode),
                },
            );
        }
    }, [isOpen, initialIdData, initialOpenScanner, applyIdFields, clearPendingIdImages]);

    // Fetch active priced membership plans for this venue whenever the modal opens.
    useEffect(() => {
        if (!isOpen || !venueId) return undefined;
        const controller = new AbortController();
        let active = true;
        setPlansLoading(true);
        setPlansError('');

        commanderFetch(`/api/commander/membership-plans?venue_id=${encodeURIComponent(venueId)}`, {
            signal: controller.signal,
        })
            .then(async (res) => {
                const json = await res.json().catch(() => null);
                if (!active) return;
                if (!res.ok || !json?.success) {
                    setActivePlans([]);
                    setPlansError(extractError(json, `Failed To Load Membership Plans (${res.status})`));
                    return;
                }
                const priced = normalizeActivePricedPlans(apiData(json).plans);
                setActivePlans(priced);
                setForm((prev) => (
                    prev.membership_tier && !priced.some((p) => p.tier === prev.membership_tier)
                        ? { ...prev, membership_tier: '' }
                        : prev
                ));
            })
            .catch((err) => {
                if (!active || err?.name === 'AbortError') return;
                setActivePlans([]);
                setPlansError(err?.message || 'Failed To Load Membership Plans.');
            })
            .finally(() => {
                if (active) setPlansLoading(false);
            });

        return () => {
            active = false;
            controller.abort();
        };
    }, [isOpen, venueId, plansReloadKey]);

    // Web Serial lifecycle: subscribe to the tab-wide shared scanner session at
    // high priority (10) while the modal is open, so opening/closing Add Member
    // never drops the hardware connection or hits "Port Is Busy".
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
            // Snapshot pixels before decodeM280FlatbedFrame wipes frame.rgba in its
            // finally block so a successful decode can also encode the cropped card
            // image for private club database storage.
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
            let flatbedPortraitUrl = null;
            const isFace = decoded.via === 'face' || decoded.mode === 'face';
            const sideKey = isFace ? 'front' : 'back';
            if (rgbaSnapshot && frame.width > 0 && frame.height > 0) {
                const rendered = renderM280FrameToCanvases(
                    rgbaSnapshot,
                    frame.width,
                    frame.height,
                    frame.info,
                );
                if (rendered) {
                    try {
                        const cardCanvas = (sideKey === 'front' && decoded.orientation === 'rotated180')
                            ? rendered.rotated180Canvas
                            : rendered.croppedCanvas;
                        const encoded = encodeEphemeralIdCanvas(cardCanvas);
                        if (encoded) {
                            flatbedImages = { [sideKey]: encoded };
                        }
                        if (sideKey === 'front') {
                            flatbedPortraitUrl = encodeIdPortraitPhoto(cardCanvas);
                        }
                    } finally {
                        rendered.dispose();
                    }
                }
            }
            applyIdFields(decoded.fields, decoded.meta || {}, 'scanner', flatbedImages, {
                portraitPhotoUrl: flatbedPortraitUrl,
                flatbedSide: sideKey,
                isBarcode: !isFace,
            });
        } finally {
            flatbedDecodingRef.current = false;
            setFlatbedDecoding(false);
            if (rgbaSnapshot) {
                try { rgbaSnapshot.fill(0); } catch (_err) { /* ignore */ }
            }
        }
    }, [applyIdFields]);

    // WebUSB M280 flatbed lifecycle: shares one tab-wide flatbed session (priority 10).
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

    const selectedPlan = activePlans.find((p) => p.tier === form.membership_tier) || null;
    const step2Ready = isValidEmail(form.email) && isValidPhone(form.phone);
    const step3Ready = Boolean(selectedPlan && form.membership_tier && form.membership_tier !== 'standard');
    const nextDisabled = (step === 2 && !step2Ready) || (step === 3 && !step3Ready);

    const validateStep = (s) => {
        if (s === 1) {
            if (!form.first_name.trim() || !form.last_name.trim()) {
                setError('First And Last Name Are Required');
                return false;
            }
        }
        if (s === 2) {
            if (!isValidEmail(form.email)) {
                setError('A Valid Email Address Is Required');
                return false;
            }
            if (!isValidPhone(form.phone)) {
                setError('A Complete Phone Number (10+ Digits) Is Required');
                return false;
            }
        }
        if (s === 3) {
            if (!step3Ready) {
                setError('Please Select An Active Membership Plan To Continue');
                return false;
            }
        }
        return true;
    };

    const nextStep = () => {
        if (validateStep(step)) {
            setStep(prev => Math.min(prev + 1, 4));
            setError('');
        }
    };

    const prevStep = () => {
        setStep(prev => Math.max(prev - 1, 1));
        setError('');
    };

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
        setPlansError('');
        if (wedgeRef.current) wedgeRef.current.value = '';
        setStep(1);
        setForm(EMPTY_FORM);
        setError('');
        onClose();
    }, [stopCamera, clearPendingIdImages, onClose]);

    const handleClose = useCallback(() => {
        if (!saving.current && canLeave()) resetAndClose();
    }, [canLeave, resetAndClose]);

    useEffect(() => {
        if (!isOpen || showIdCapture) return undefined;
        function onKey(event) {
            if (event.key === 'Escape' && !event.defaultPrevented) handleClose();
        }
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [isOpen, showIdCapture, handleClose]);

    if (!isOpen) return null;

    return (
        <div ref={overlay} className="fixed inset-0 z-50 flex items-center justify-center p-2">
            <div className="absolute inset-0 bg-black/60" onClick={handleClose} />

            <div role="dialog" aria-modal="true" aria-label="New Club Member" className="relative bg-[#0A1829] rounded-xl w-full max-w-lg max-h-full overflow-y-auto border border-[#445E77] shadow-2xl">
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
                    <button aria-label="Close Add Member" disabled={submitting} onClick={handleClose} className="p-2 hover:bg-[#132A42] rounded-lg">
                        <X className="w-5 h-5 text-[#BDD0E2]" />
                    </button>
                </div>

                {/* Progress Bar */}
                <div className="px-4 pt-3">
                    <div className="flex gap-1">
                        {[1, 2, 3, 4].map(s => (
                            <div key={s} className={`h-1 flex-1 rounded-full transition-colors ${s <= step ? 'bg-[#0C55C0]' : 'bg-[#132A42]'
                                }`} />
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
                            <div className="bg-[#040D18] rounded-lg p-4 space-y-3">
                                <div className="grid grid-cols-2 gap-3">
                                    <button
                                        onClick={() => { setIdNotice(null); setShowIdCapture(true); }}
                                        className="py-5 px-3 border-2 border-dashed border-[#445E77] rounded-lg flex flex-col items-center gap-2 hover:border-[#1054AE] transition-colors"
                                    >
                                        <ScanLine className="w-7 h-7 text-[#F2F7FF]" />
                                        <span className="text-sm font-medium text-[#F2F7FF]">Scan ID</span>
                                        <span className="text-xs text-[#9FB3C8] text-center">Camera - Front And Back</span>
                                    </button>
                                    <button
                                        onClick={() => { setIdNotice(null); setWedgeOpen((open) => !open); }}
                                        className="py-5 px-3 border-2 border-dashed border-[#445E77] rounded-lg flex flex-col items-center gap-2 hover:border-[#1054AE] transition-colors"
                                    >
                                        <Keyboard className="w-7 h-7 text-[#BDD0E2]" />
                                        <span className="text-sm font-medium text-[#F2F7FF]">ID Scanner</span>
                                        <span className="text-xs text-[#9FB3C8] text-center">
                                            {(flatbedState.status === 'connected' || flatbedState.status === 'scanning' || serialState.status === 'connected')
                                                ? 'USB Scanner Connected'
                                                : 'USB Or Keyboard Reader'}
                                        </span>
                                    </button>
                                </div>

                                {(flatbedState.status === 'connected' || flatbedState.status === 'scanning') && !wedgeOpen && (
                                    <div className="p-2.5 rounded-lg bg-[#0C55C0]/10 border border-[#1054AE]/40 flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <Usb className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                            <p className="text-xs text-[#F2F7FF] truncate">
                                                {flatbedState.deviceLabel} Ready - Place ID On Glass
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            disabled={flatbedState.status === 'scanning' || flatbedDecoding}
                                            onClick={handleScanFlatbed}
                                            className="px-3 py-1.5 bg-[#0C55C0] text-[#F2F7FF] rounded-lg text-xs font-medium flex items-center gap-1.5 flex-shrink-0 disabled:opacity-60"
                                        >
                                            {(flatbedState.status === 'scanning' || flatbedDecoding)
                                                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                : <ScanLine className="w-3.5 h-3.5" />}
                                            {flatbedState.status === 'scanning'
                                                ? 'Scanning...'
                                                : flatbedDecoding
                                                    ? 'Reading ID...'
                                                    : flatbedSidesScanned.front && !flatbedSidesScanned.back
                                                        ? 'Scan Back Of ID'
                                                        : !flatbedSidesScanned.front && flatbedSidesScanned.back
                                                            ? 'Scan Front Of ID'
                                                            : 'Scan ID On Flatbed'}
                                        </button>
                                    </div>
                                )}

                                {(flatbedSidesScanned.front !== flatbedSidesScanned.back) && (
                                    <div className="p-3 rounded-lg bg-[#0C55C0]/15 border border-[#1054AE]/50 flex flex-wrap items-center justify-between gap-2.5">
                                        <div className="space-y-0.5 min-w-0 flex-1">
                                            <p className="text-xs font-semibold text-[#F2F7FF]">
                                                {flatbedSidesScanned.front
                                                    ? 'Front Scanned - Flip ID Over For Back Barcode'
                                                    : 'Back Scanned - Flip ID Over For Member Photo'}
                                            </p>
                                            <p className="text-xs text-[#BDD0E2]">
                                                {flatbedSidesScanned.front
                                                    ? 'Place The Back Of The ID Face-Down On The Glass And Click Scan Back Of ID (Or Press The Scanner Button) To Capture The Barcode & DL Number.'
                                                    : 'Place The Front Of The ID Face-Down On The Glass And Click Scan Front Of ID (Or Press The Scanner Button) To Capture The Member Photo & Front Image.'}
                                            </p>
                                        </div>
                                        {(flatbedState.status === 'connected' || flatbedState.status === 'scanning') && (
                                            <button
                                                type="button"
                                                disabled={flatbedState.status === 'scanning' || flatbedDecoding}
                                                onClick={handleScanFlatbed}
                                                className="px-3 py-1.5 bg-[#0C55C0] hover:bg-[#0A4AA8] text-[#F2F7FF] rounded-lg text-xs font-semibold flex items-center gap-1.5 flex-shrink-0 disabled:opacity-60"
                                            >
                                                {(flatbedState.status === 'scanning' || flatbedDecoding)
                                                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                    : <ScanLine className="w-3.5 h-3.5" />}
                                                {flatbedSidesScanned.front ? 'Scan Back Of ID' : 'Scan Front Of ID'}
                                            </button>
                                        )}
                                    </div>
                                )}

                                {serialState.status === 'connected' && flatbedState.status !== 'connected' && flatbedState.status !== 'scanning' && !wedgeOpen && (
                                    <div className="p-2.5 rounded-lg bg-[#0C55C0]/10 border border-[#1054AE]/40 flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <Usb className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                            <p className="text-xs text-[#F2F7FF] truncate">
                                                {serialState.deviceLabel} Ready ({serialState.baudRate} Baud) - Slide In Barcode Slot Or Swipe MagStripe
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setWedgeOpen(true)}
                                            className="text-xs text-[#F2F7FF] flex-shrink-0"
                                        >
                                            Settings
                                        </button>
                                    </div>
                                )}

                                {/* Hardware scanner drawer: M280 Flatbed (WebUSB) + USB Slot (Web Serial) + Keyboard-Wedge */}
                                {wedgeOpen && (
                                    <div className="space-y-3 pt-1">
                                        {usbSupported && (
                                            <div className="p-3 rounded-lg bg-[#0A1829] border border-[#445E77] space-y-2.5">
                                                <div className="flex items-center justify-between gap-2">
                                                    <div className="flex items-center gap-2 min-w-0">
                                                        <ScanLine className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                                        <span className="text-xs font-semibold text-[#F2F7FF]">
                                                            {(flatbedState.status === 'connected' || flatbedState.status === 'scanning')
                                                                ? `Connected: ${flatbedState.deviceLabel}`
                                                                : 'M280 Flatbed Glass Scanner (USB)'}
                                                        </span>
                                                    </div>
                                                    {(flatbedState.status === 'connected' || flatbedState.status === 'scanning') && (
                                                        <button
                                                            type="button"
                                                            onClick={handleDisconnectFlatbed}
                                                            className="px-2.5 py-1 bg-[#132A42] border border-[#445E77] rounded-lg text-xs text-[#BDD0E2] flex items-center gap-1 flex-shrink-0"
                                                        >
                                                            <Unplug className="w-3.5 h-3.5" /> Disconnect
                                                        </button>
                                                    )}
                                                </div>

                                                {(flatbedState.status === 'connected' || flatbedState.status === 'scanning') ? (
                                                    <>
                                                        <button
                                                            type="button"
                                                            disabled={flatbedState.status === 'scanning' || flatbedDecoding}
                                                            onClick={handleScanFlatbed}
                                                            className="w-full py-2.5 px-3 bg-[#0C55C0] text-[#F2F7FF] rounded-lg text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-60"
                                                        >
                                                            {(flatbedState.status === 'scanning' || flatbedDecoding)
                                                                ? <Loader2 className="w-4 h-4 animate-spin" />
                                                                : <ScanLine className="w-4 h-4" />}
                                                            {flatbedState.status === 'scanning'
                                                                ? 'Scanning Flatbed...'
                                                                : flatbedDecoding
                                                                    ? 'Reading ID...'
                                                                    : flatbedSidesScanned.front && !flatbedSidesScanned.back
                                                                        ? 'Scan Back Of ID'
                                                                        : !flatbedSidesScanned.front && flatbedSidesScanned.back
                                                                            ? 'Scan Front Of ID'
                                                                            : 'Scan ID On Flatbed'}
                                                        </button>
                                                        <p className="text-xs text-[#9FB3C8]">
                                                            Place Front Or Back Of ID Face-Down On The Glass, Then Click Scan Or Press The Scanner Button.
                                                        </p>
                                                    </>
                                                ) : (
                                                    <>
                                                        <button
                                                            type="button"
                                                            disabled={flatbedState.status === 'connecting'}
                                                            onClick={handleConnectFlatbed}
                                                            className="w-full py-2 px-3 bg-[#0C55C0] text-[#F2F7FF] rounded-lg text-xs font-medium flex items-center justify-center gap-2 disabled:opacity-60"
                                                        >
                                                            {flatbedState.status === 'connecting'
                                                                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                                : <Usb className="w-3.5 h-3.5" />}
                                                            {flatbedState.status === 'connecting' ? 'Connecting Flatbed...' : 'Connect M280 Flatbed Glass'}
                                                        </button>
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
                                                            <button
                                                                type="button"
                                                                disabled={pingingSlot}
                                                                onClick={handlePingSlotScanner}
                                                                className="px-3 py-1.5 bg-[#0C55C0] text-[#F2F7FF] rounded-lg text-xs font-medium flex items-center gap-1.5 disabled:opacity-60"
                                                            >
                                                                {pingingSlot ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                                                                {pingingSlot ? 'Testing...' : 'Test Slot Reader'}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={handleDisconnectUsbScanner}
                                                                className="px-3 py-1.5 bg-[#132A42] border border-[#445E77] rounded-lg text-xs text-[#BDD0E2] flex items-center gap-1.5"
                                                            >
                                                                <Unplug className="w-3.5 h-3.5" /> Disconnect
                                                            </button>
                                                        </>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            disabled={serialState.status === 'connecting'}
                                                            onClick={handleConnectUsbScanner}
                                                            className="w-full py-2 px-3 bg-[#132A42] border border-[#445E77] text-[#F2F7FF] rounded-lg text-xs font-medium flex items-center justify-center gap-2 disabled:opacity-60"
                                                        >
                                                            {serialState.status === 'connecting'
                                                                ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                                : <Usb className="w-3.5 h-3.5" />}
                                                            {serialState.status === 'connecting' ? 'Connecting...' : 'Connect USB Scanner'}
                                                        </button>
                                                    )}
                                                </div>

                                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#9FB3C8]">
                                                    <span>
                                                        {serialState.status === 'connected'
                                                            ? 'Slide ID Through The Narrow Vertical Barcode Slot Or Swipe MagStripe.'
                                                            : 'Pairs The Side Barcode Slot And MagStripe Reader (E-Seek / COM).'}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        onClick={() => setShowBaudSelect((v) => !v)}
                                                        className="text-[11px] text-[#BDD0E2] underline"
                                                    >
                                                        Speed: {serialBaudRate} Baud
                                                    </button>
                                                </div>

                                                {showBaudSelect && (
                                                    <label className="flex items-center justify-between gap-2 pt-1 border-t border-[#445E77]/60 text-xs text-[#9FB3C8]">
                                                        <span>Connection Speed (Advanced)</span>
                                                        <select
                                                            aria-label="USB Scanner Baud Rate"
                                                            value={serialBaudRate}
                                                            onChange={(e) => handleBaudRateChange(e.target.value)}
                                                            className="px-2 py-1 bg-[#132A42] border border-[#445E77] rounded text-xs text-[#F2F7FF] focus:outline-none"
                                                        >
                                                            {SUPPORTED_BAUD_RATES.map((rate) => (
                                                                <option key={rate} value={rate}>
                                                                    {rate}{rate === DEFAULT_BAUD_RATE ? ' (E-Seek)' : ''}
                                                                </option>
                                                            ))}
                                                        </select>
                                                    </label>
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
                                            <button
                                                type="button"
                                                onClick={() => setShowWedgeInput(true)}
                                                className="text-xs text-[#9FB3C8] underline"
                                            >
                                                Or Use Keyboard-Wedge Reader Box
                                            </button>
                                        )}

                                        <div>
                                            <button
                                                type="button"
                                                onClick={() => { if (wedgeRef.current) wedgeRef.current.value = ''; setWedgeOpen(false); }}
                                                className="px-3 py-1.5 text-xs text-[#BDD0E2]"
                                            >
                                                Hide Scanner Controls
                                            </button>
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
                                    <div className="p-2.5 rounded-lg bg-[#0C55C0]/10 border border-[#1054AE]/40 flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                            <span className="text-xs text-[#F2F7FF]">
                                                ID Images Ready (Club Database Only - Never Saved To Device)
                                            </span>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={clearPendingIdImages}
                                            className="px-2 py-1 bg-[#132A42] border border-[#445E77] rounded text-xs text-[#BDD0E2] hover:text-[#F2F7FF] flex-shrink-0"
                                        >
                                            Clear
                                        </button>
                                    </div>
                                )}

                                {/* Member photo. A headshot for the member record, kept
                                    separate from ID capture so the two are never confused. */}
                                <div className="border-t border-[#445E77] pt-3">
                                    {showCamera ? (
                                        <div className="space-y-3">
                                            <video ref={videoRef} autoPlay playsInline className="w-full rounded-lg bg-black" />
                                            <div className="flex gap-2">
                                                <button onClick={capturePhoto} className="flex-1 py-2 bg-[#0C55C0] text-white rounded-lg text-sm font-medium flex items-center justify-center gap-2">
                                                    <Camera className="w-4 h-4" /> Capture Photo
                                                </button>
                                                <button onClick={stopCamera} className="px-4 py-2 bg-[#132A42] text-[#BDD0E2] rounded-lg text-sm">
                                                    Cancel
                                                </button>
                                            </div>
                                        </div>
                                    ) : form.photo_url ? (
                                        <div className="text-center space-y-2">
                                            <img src={form.photo_url} alt="Member" className="w-32 h-32 object-cover rounded-full mx-auto" />
                                            <button onClick={() => updateForm('photo_url', '')} className="text-xs text-[#F2F7FF]">Remove Photo</button>
                                        </div>
                                    ) : (
                                        <button onClick={startCamera} className="w-full py-3 flex items-center justify-center gap-2 text-sm text-[#BDD0E2] hover:text-[#F2F7FF]">
                                            <Camera className="w-4 h-4" />
                                            Take Member Photo
                                            <span className="text-xs text-[#9FB3C8]">- Optional</span>
                                        </button>
                                    )}
                                </div>
                            </div>

                            {/* Name Fields */}
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">First Name *</label>
                                    <input type="text" value={form.first_name} onChange={e => updateForm('first_name', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                                        placeholder="John" />
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">Last Name *</label>
                                    <input type="text" value={form.last_name} onChange={e => updateForm('last_name', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                                        placeholder="Smith" />
                                </div>
                            </div>

                            {/* DOB */}
                            <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                                    <Calendar className="w-3 h-3" /> Date Of Birth
                                </label>
                                <input type="date" value={form.date_of_birth} onChange={e => updateForm('date_of_birth', e.target.value)}
                                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none" />
                            </div>

                            {/* ID Info */}
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                                        <CreditCard className="w-3 h-3" /> ID Type
                                    </label>
                                    <select value={form.id_type} onChange={e => updateForm('id_type', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none">
                                        {ID_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">ID Number</label>
                                    <input type="text" value={form.id_number} onChange={e => updateForm('id_number', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                                        placeholder="DL12345678" />
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">Issuing State</label>
                                    <select value={form.id_state} onChange={e => updateForm('id_state', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none">
                                        <option value="">Select...</option>
                                        {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">ID Expiry</label>
                                    <input type="date" value={form.id_expiry} onChange={e => updateForm('id_expiry', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none" />
                                </div>
                            </div>
                        </>
                    )}

                    {/* Step 2: Contact & Address */}
                    {step === 2 && (
                        <>
                            <p className="text-sm text-[#BDD0E2] font-medium">Contact Information</p>

                            <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                                    <Mail className="w-3 h-3" /> Email *
                                </label>
                                <input type="email" required value={form.email} onChange={e => updateForm('email', e.target.value)}
                                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                                    placeholder="john@example.com" />
                                {form.email.trim() && !isValidEmail(form.email) && (
                                    <p className="text-xs text-[#EF4444] mt-1">Enter A Valid Email Address</p>
                                )}
                            </div>

                            <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                                    <Phone className="w-3 h-3" /> Phone *
                                </label>
                                <input type="tel" required value={form.phone} onChange={e => updateForm('phone', e.target.value)}
                                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                                    placeholder="(555) 123-4567" />
                                {form.phone.trim() && !isValidPhone(form.phone) && (
                                    <p className="text-xs text-[#EF4444] mt-1">Enter A Complete Phone Number (At Least 10 Digits)</p>
                                )}
                            </div>

                            <p className="text-sm text-[#BDD0E2] font-medium mt-4 flex items-center gap-1">
                                <MapPin className="w-3 h-3" /> Address
                            </p>

                            <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1">Street</label>
                                <input type="text" value={form.address_street} onChange={e => updateForm('address_street', e.target.value)}
                                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                                    placeholder="123 Main St" />
                            </div>

                            <div className="grid grid-cols-4 gap-3">
                                <div className="col-span-2">
                                    <label className="block text-xs text-[#BDD0E2] mb-1">City</label>
                                    <input type="text" value={form.address_city} onChange={e => updateForm('address_city', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                                        placeholder="City" />
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">State</label>
                                    <select value={form.address_state} onChange={e => updateForm('address_state', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none">
                                        <option value="">--</option>
                                        {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">ZIP</label>
                                    <input type="text" value={form.address_zip} onChange={e => updateForm('address_zip', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                                        placeholder="40202" maxLength={10} />
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                                    <FileText className="w-3 h-3" /> Notes
                                </label>
                                <textarea value={form.notes} onChange={e => updateForm('notes', e.target.value)}
                                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none resize-none"
                                    rows={2} placeholder="Optional Notes About This Member..." />
                            </div>
                        </>
                    )}

                    {/* Step 3: Membership Tier */}
                    {step === 3 && (
                        <>
                            <p className="text-sm text-[#BDD0E2] font-medium flex items-center gap-1">
                                <Shield className="w-3 h-3" /> Select Membership Plan *
                            </p>

                            {plansLoading ? (
                                <div className="p-6 rounded-xl bg-[#040D18] border border-[#445E77] flex items-center justify-center gap-2 text-sm text-[#BDD0E2]">
                                    <Loader2 className="w-4 h-4 animate-spin" /> Loading Membership Plans...
                                </div>
                            ) : plansError ? (
                                <div role="alert" className="p-4 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/30 space-y-2.5">
                                    <p className="text-sm text-[#EF4444]">{plansError}</p>
                                    <button
                                        type="button"
                                        onClick={() => setPlansReloadKey((k) => k + 1)}
                                        className="px-3 py-1.5 bg-[#132A42] border border-[#445E77] rounded-lg text-xs font-medium text-[#F2F7FF]"
                                    >
                                        Retry Loading Plans
                                    </button>
                                </div>
                            ) : activePlans.length === 0 ? (
                                <div className="p-4 rounded-xl bg-[#040D18] border border-[#445E77] space-y-1">
                                    <p className="text-sm font-medium text-[#F2F7FF]">No Active Paid Membership Plans Available</p>
                                    <p className="text-xs text-[#BDD0E2]">
                                        Configure At Least One Active Priced Plan In Membership Plans Settings Before Registering A Member.
                                    </p>
                                </div>
                            ) : (
                                <div className="space-y-3">
                                    {activePlans.map((plan) => (
                                        <button
                                            key={plan.id}
                                            type="button"
                                            onClick={() => updateForm('membership_tier', plan.tier)}
                                            className={`w-full p-4 rounded-xl border-2 text-left transition-all ${form.membership_tier === plan.tier
                                                ? 'border-[#1054AE] bg-[#0C55C0]/10'
                                                : 'border-[#445E77] bg-[#040D18] hover:border-[#5A7590]'
                                                }`}
                                        >
                                            <div className="flex items-center justify-between gap-3">
                                                <div className="flex items-center gap-3 min-w-0">
                                                    <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${form.membership_tier === plan.tier ? 'border-[#1054AE] bg-[#0C55C0]' : 'border-[#9FB3C8]'
                                                        }`}>
                                                        {form.membership_tier === plan.tier && <Check className="w-3 h-3 text-white" />}
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="font-semibold text-[#F2F7FF]">{plan.name}</div>
                                                        {plan.description && (
                                                            <div className="text-xs text-[#BDD0E2]">{plan.description}</div>
                                                        )}
                                                    </div>
                                                </div>
                                                <span className="text-sm font-bold text-[#F2F7FF] flex-shrink-0">
                                                    {plan.priceLabel}
                                                </span>
                                            </div>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </>
                    )}

                    {/* Step 4: Review & Confirm */}
                    {step === 4 && (
                        <>
                            <p className="text-sm text-[#BDD0E2] font-medium">Review Member Information</p>

                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                {/* Photo */}
                                {form.photo_url && (
                                    <div className="text-center">
                                        <img src={form.photo_url} alt="Member" className="w-24 h-24 object-cover rounded-full mx-auto border-2 border-[#445E77]" />
                                    </div>
                                )}

                                {/* Name */}
                                <div className="text-center">
                                    <h3 className="text-xl font-bold text-[#F2F7FF]">{form.first_name} {form.last_name}</h3>
                                    <span className="inline-block mt-1 px-3 py-1 rounded-full text-xs font-medium bg-[#0C55C0]/20 text-[#F2F7FF]">
                                        {selectedPlan ? `${selectedPlan.name} (${selectedPlan.priceLabel})` : form.membership_tier}
                                    </span>
                                </div>

                                {/* Details Grid */}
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
                                        <div className="col-span-2"><span className="text-[#9FB3C8]">Address:</span> <span className="text-[#F2F7FF]">{form.address_street}{form.address_street && ', '}{form.address_city}, {form.address_state} {form.address_zip}</span></div>
                                    )}
                                </div>

                                {(idImagesAttached.front || idImagesAttached.back) && (
                                    <div className="p-2.5 rounded-lg bg-[#0C55C0]/10 border border-[#1054AE]/40 flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 min-w-0">
                                            <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                            <span className="text-xs text-[#F2F7FF]">
                                                ID Images Ready (Club Database Only - Never Saved To Device)
                                            </span>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={clearPendingIdImages}
                                            className="px-2 py-1 bg-[#132A42] border border-[#445E77] rounded text-xs text-[#BDD0E2] hover:text-[#F2F7FF] flex-shrink-0"
                                        >
                                            Clear
                                        </button>
                                    </div>
                                )}
                            </div>
                        </>
                    )}
                </div>

                {/* Footer / Navigation */}
                <div className="sticky bottom-0 bg-[#0A1829] border-t border-[#445E77] p-4 flex items-center justify-between">
                    {step > 1 ? (
                        <button disabled={submitting} onClick={prevStep} className="flex items-center gap-1 px-4 py-2.5 text-[#BDD0E2] hover:bg-[#132A42] rounded-lg text-sm font-medium">
                            <ChevronLeft className="w-4 h-4" /> Back
                        </button>
                    ) : (
                        <div />
                    )}

                    {step < 4 ? (
                        <button
                            onClick={nextStep}
                            disabled={nextDisabled}
                            className="flex items-center gap-1 px-6 py-2.5 bg-[#0C55C0] hover:bg-[#0A4AA8] disabled:bg-[#132A42] disabled:text-[#9FB3C8] disabled:cursor-not-allowed text-white rounded-lg text-sm font-medium"
                        >
                            Next <ChevronRight className="w-4 h-4" />
                        </button>
                    ) : (
                        <button onClick={handleSubmit} disabled={submitting}
                            className="flex items-center gap-2 px-6 py-2.5 bg-[#0C55C0] hover:bg-[#0A4AA8] disabled:bg-[#132A42] text-white rounded-lg text-sm font-medium">
                            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                            {submitting ? 'Saving…' : 'Create Member'}
                        </button>
                    )}
                </div>
            </div>

            {/* Front and back capture. Hands back parsed fields plus ephemeral
                JPEG crops for private club database upload only; local buffers
                are destroyed inside the modal before it calls back. */}
            <IdCaptureModal
                isOpen={showIdCapture}
                onClose={() => setShowIdCapture(false)}
                onComplete={({ fields, meta, source, idImages, portraitPhotoUrl }) => applyIdFields(
                    fields,
                    meta,
                    source,
                    idImages,
                    {
                        portraitPhotoUrl: portraitPhotoUrl || null,
                        isBarcode: Boolean(fields && Object.keys(fields).length > 0 && meta?.source !== 'face'),
                    },
                )}
                onUseHardwareScanner={() => setWedgeOpen(true)}
            />
        </div>
    );
}
