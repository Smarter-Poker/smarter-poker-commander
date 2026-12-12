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
    ScanLine, Keyboard, ShieldCheck, Link2, Search, UserCheck
} from 'lucide-react';
import { useFormExitGuard, useFormViewport } from '../../../hooks/useFormExitGuard';
import IdCaptureModal from './IdCaptureModal';
import { parseAamva, looksLikeAamva, ageOn, isExpired } from '../../../lib/idscan/aamva.mjs';
import { commanderFetch } from '../../../lib/commander/commanderFetch';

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
    'VA', 'WA', 'WV', 'WI', 'WY', 'DC'
];

// Values the form starts with because a control needs one, not because a
// member of staff picked them. A scan is allowed to replace these.
const FIELD_DEFAULTS = {
    id_type: 'drivers_license',
};

const TIERS = [
    { value: 'standard', label: 'No Plan', desc: 'Sell A Plan At The Cashier', color: '#BDD0E2' },
    { value: 'daily', label: 'Daily', desc: 'Single-Day Access Pass', color: '#3B82F6' },
    { value: 'weekly', label: 'Weekly', desc: '7-Day Membership', color: '#22D3EE' },
    { value: 'monthly', label: 'Monthly', desc: '30-Day Membership', color: '#86DAFF' },
    { value: 'yearly', label: 'Yearly', desc: 'Full Year Membership', color: '#5AA9FF' },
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

export default function AddMemberModal({ isOpen, onClose, onSubmit, venueId }) {
    const [step, setStep] = useState(1);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [showCamera, setShowCamera] = useState(false);
    const [showIdCapture, setShowIdCapture] = useState(false);
    const [idSource, setIdSource] = useState(null);   // 'camera' | 'scanner'
    const [idNotice, setIdNotice] = useState(null);
    const [wedgeOpen, setWedgeOpen] = useState(false);
    const videoRef = useRef(null);
    const streamRef = useRef(null);
    const wedgeRef = useRef(null);

    const [form, setForm] = useState(EMPTY_FORM);
    const [selectedProfile, setSelectedProfile] = useState(null);
    const [profileQuery, setProfileQuery] = useState('');
    const [profileResults, setProfileResults] = useState([]);
    const [profileSearching, setProfileSearching] = useState(false);
    const [profileSearchError, setProfileSearchError] = useState('');
    const saving = useRef(false);
    const requestId = useRef(null);
    const dirty = Boolean(selectedProfile) || Object.keys(EMPTY_FORM).some(key => form[key] !== EMPTY_FORM[key]);
    const canLeave = useFormExitGuard(isOpen && dirty, isOpen && submitting);
    const overlay = useFormViewport(isOpen);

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
        setForm(prev => ({ ...prev, [field]: value }));
        setError('');
    };

    // Camera for ID scanning / photo capture
    const startCamera = useCallback(async () => {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }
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
    }, []);

    const stopCamera = useCallback(() => {
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => t.stop());
            streamRef.current = null;
        }
        setShowCamera(false);
    }, []);

    // ── ID capture ──────────────────────────────────────────────────────────
    // Two paths, one parser. A tablet camera reads the PDF417 barcode on the
    // back of the licence; a hardware ID scanner types the identical AAMVA
    // payload into the field below. Both arrive here as parsed fields.

    const applyIdFields = useCallback((fields, meta, source) => {
        if (!fields || !Object.keys(fields).length) {
            setIdNotice({
                tone: 'warn',
                text: 'No Details Could Be Read. Enter Them By Hand Below.',
            });
            return;
        }
        // Merge, never clobber: anything staff already typed stays. The parser
        // omits empty keys precisely so this cannot blank a filled field.
        //
        // A field still sitting at its initial default counts as untouched.
        // id_type starts as 'drivers_license' because the select needs a
        // value, not because anybody chose it, and treating that as staff
        // input meant scanning a State ID silently filed it as a licence.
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

        setIdNotice({
            tone: flags.length ? 'warn' : 'ok',
            text: flags.length
                ? `Details Filled In. ${flags.join('. ')}.`
                : `Details Filled In From The ID${age != null ? ` - Age ${age}` : ''}.`,
        });
    }, []);

    /**
     * Keyboard-wedge ID scanners behave like a very fast typist and finish with
     * a return. The payload is parsed as soon as it looks like an AAMVA record,
     * then the field is cleared: the raw barcode string is the entire
     * machine-readable record and there is no reason to leave it sitting in the
     * DOM once its fields have been taken.
     */
    const handleWedgeInput = useCallback((value) => {
        if (!looksLikeAamva(value)) return false;
        const record = parseAamva(value);
        if (!record.ok) {
            setIdNotice({ tone: 'warn', text: 'That Scan Could Not Be Read As An ID.' });
            return false;
        }
        applyIdFields(record.fields, record.meta, 'scanner');
        if (wedgeRef.current) wedgeRef.current.value = '';
        setWedgeOpen(false);
        return true;
    }, [applyIdFields]);

    useEffect(() => {
        if (wedgeOpen && wedgeRef.current) wedgeRef.current.focus();
    }, [wedgeOpen]);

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

            onSubmit?.(payload.member);
            resetAndClose();
        } catch (err) {
            setError(err?.message || 'Failed To Create Member');
        } finally {
            saving.current = false;
            setSubmitting(false);
        }
    };

    const resetAndClose = () => {
        requestId.current = null;
        stopCamera();
        setShowIdCapture(false);
        setWedgeOpen(false);
        setIdNotice(null);
        setIdSource(null);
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
    };

    const handleClose = () => {
        if (!saving.current && canLeave()) resetAndClose();
    };

    useEffect(() => {
        if (!isOpen || showIdCapture) return;
        function onKey(event) {
            if (event.key === 'Escape' && !event.defaultPrevented) handleClose();
        }
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    });

    if (!isOpen) return null;

    return (
        <div ref={overlay} className="fixed inset-0 z-50 flex items-center justify-center p-2">
            <div className="absolute inset-0 bg-black/60" onClick={handleClose} />

            <div role="dialog" aria-modal="true" aria-label="New Club Member" className="relative bg-[#0A1829] rounded-xl w-full max-w-lg max-h-full overflow-y-auto border border-[#445E77] shadow-2xl">
                {/* Header */}
                <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] p-4 flex items-center justify-between z-10">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-full flex items-center justify-center">
                            <User className="w-5 h-5 text-[#86DAFF]" />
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
                                        className="py-5 px-3 border-2 border-dashed border-[#445E77] rounded-lg flex flex-col items-center gap-2 hover:border-[#1981EC] transition-colors"
                                    >
                                        <ScanLine className="w-7 h-7 text-[#86DAFF]" />
                                        <span className="text-sm font-medium text-[#F2F7FF]">Scan ID</span>
                                        <span className="text-xs text-[#9FB3C8] text-center">Camera - Front And Back</span>
                                    </button>
                                    <button
                                        onClick={() => { setIdNotice(null); setWedgeOpen(true); }}
                                        className="py-5 px-3 border-2 border-dashed border-[#445E77] rounded-lg flex flex-col items-center gap-2 hover:border-[#1981EC] transition-colors"
                                    >
                                        <Keyboard className="w-7 h-7 text-[#BDD0E2]" />
                                        <span className="text-sm font-medium text-[#F2F7FF]">ID Scanner</span>
                                        <span className="text-xs text-[#9FB3C8] text-center">Hardware Reader</span>
                                    </button>
                                </div>

                                {/* Keyboard-wedge target. Cleared the moment it parses. */}
                                {wedgeOpen && (
                                    <div className="space-y-2">
                                        <p className="text-xs text-[#BDD0E2]">
                                            Swipe Or Scan The ID Now. The Reader Types Into The Box Below.
                                        </p>
                                        <textarea
                                            ref={wedgeRef}
                                            rows={2}
                                            onChange={(e) => handleWedgeInput(e.target.value)}
                                            onBlur={() => { if (wedgeRef.current) wedgeRef.current.value = ''; }}
                                            className="w-full px-3 py-2.5 bg-[#132A42] border border-[#1981EC] rounded-lg text-[#F2F7FF] text-xs font-mono focus:outline-none resize-none"
                                            placeholder="Waiting For The ID Scanner..."
                                            aria-label="ID Scanner Input"
                                        />
                                        <button onClick={() => { if (wedgeRef.current) wedgeRef.current.value = ''; setWedgeOpen(false); }}
                                            className="text-xs text-[#BDD0E2]">Cancel</button>
                                    </div>
                                )}

                                {idNotice && (
                                    <div className={`p-2.5 rounded-lg flex items-start gap-2 border ${idNotice.tone === 'ok'
                                        ? 'bg-[#0C55C0]/10 border-[#86DAFF]/30'
                                        : 'bg-[#22D3EE]/10 border-[#22D3EE]/30'}`}>
                                        {idNotice.tone === 'ok'
                                            ? <ShieldCheck className="w-4 h-4 text-[#86DAFF] flex-shrink-0 mt-0.5" />
                                            : <AlertCircle className="w-4 h-4 text-[#22D3EE] flex-shrink-0 mt-0.5" />}
                                        <p className={`text-xs ${idNotice.tone === 'ok' ? 'text-[#86DAFF]' : 'text-[#22D3EE]'}`}>
                                            {idNotice.text}
                                            {idSource && idNotice.tone === 'ok' && (
                                                <span className="text-[#9FB3C8]">
                                                    {idSource === 'camera' ? ' Image Discarded.' : ''}
                                                </span>
                                            )}
                                        </p>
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
                                            <button onClick={() => updateForm('photo_url', '')} className="text-xs text-[#86DAFF]">Remove Photo</button>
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
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none"
                                        placeholder="John" />
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">Last Name *</label>
                                    <input type="text" value={form.last_name} onChange={e => updateForm('last_name', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none"
                                        placeholder="Smith" />
                                </div>
                            </div>

                            {/* DOB */}
                            <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                                    <Calendar className="w-3 h-3" /> Date Of Birth
                                </label>
                                <input type="date" value={form.date_of_birth} onChange={e => updateForm('date_of_birth', e.target.value)}
                                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none" />
                            </div>

                            {/* ID Info */}
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                                        <CreditCard className="w-3 h-3" /> ID Type
                                    </label>
                                    <select value={form.id_type} onChange={e => updateForm('id_type', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none">
                                        {ID_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">ID Number</label>
                                    <input type="text" value={form.id_number} onChange={e => updateForm('id_number', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none"
                                        placeholder="DL12345678" />
                                </div>
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">Issuing State</label>
                                    <select value={form.id_state} onChange={e => updateForm('id_state', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none">
                                        <option value="">Select...</option>
                                        {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">ID Expiry</label>
                                    <input type="date" value={form.id_expiry} onChange={e => updateForm('id_expiry', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none" />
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
                                    <Mail className="w-3 h-3" /> Email
                                </label>
                                <input type="email" value={form.email} onChange={e => updateForm('email', e.target.value)}
                                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none"
                                    placeholder="john@example.com" />
                            </div>

                            <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                                    <Phone className="w-3 h-3" /> Phone
                                </label>
                                <input type="tel" value={form.phone} onChange={e => updateForm('phone', e.target.value)}
                                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none"
                                    placeholder="(555) 123-4567" />
                            </div>

                            <p className="text-sm text-[#BDD0E2] font-medium mt-4 flex items-center gap-1">
                                <MapPin className="w-3 h-3" /> Address
                            </p>

                            <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1">Street</label>
                                <input type="text" value={form.address_street} onChange={e => updateForm('address_street', e.target.value)}
                                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none"
                                    placeholder="123 Main St" />
                            </div>

                            <div className="grid grid-cols-4 gap-3">
                                <div className="col-span-2">
                                    <label className="block text-xs text-[#BDD0E2] mb-1">City</label>
                                    <input type="text" value={form.address_city} onChange={e => updateForm('address_city', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none"
                                        placeholder="City" />
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">State</label>
                                    <select value={form.address_state} onChange={e => updateForm('address_state', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none">
                                        <option value="">--</option>
                                        {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs text-[#BDD0E2] mb-1">ZIP</label>
                                    <input type="text" value={form.address_zip} onChange={e => updateForm('address_zip', e.target.value)}
                                        className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none"
                                        placeholder="40202" maxLength={10} />
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs text-[#BDD0E2] mb-1 flex items-center gap-1">
                                    <FileText className="w-3 h-3" /> Notes
                                </label>
                                <textarea value={form.notes} onChange={e => updateForm('notes', e.target.value)}
                                    className="w-full px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1981EC] focus:outline-none resize-none"
                                    rows={2} placeholder="Optional Notes About This Member..." />
                            </div>

                            {/* Optional Smarter.Poker Player Account Link */}
                            <div className="bg-[#040D18] border border-[#445E77] rounded-xl p-3 space-y-2.5" data-testid="add-member-profile-picker">
                                <div className="flex items-center justify-between gap-2">
                                    <p className="text-xs font-semibold text-[#F2F7FF] flex items-center gap-1.5">
                                        <Link2 className="w-3.5 h-3.5 text-[#86DAFF]" />
                                        Smarter.Poker Player Account (Optional)
                                    </p>
                                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                        selectedProfile
                                            ? 'bg-[#1981EC]/20 text-[#86DAFF] border border-[#5AA9FF]/40'
                                            : 'bg-[#132A42] text-[#9FB3C8] border border-[#445E77]'
                                    }`}>
                                        {selectedProfile ? 'Linked' : 'Unlinked'}
                                    </span>
                                </div>
                                <p className="text-xs text-[#9FB3C8]">
                                    Link Now For Push Alerts, Waitlist Updates, And Player Rewards.
                                </p>

                                {selectedProfile ? (
                                    <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#132A42] border border-[#1981EC]/60">
                                        <div className="min-w-0 flex-1">
                                            <p className="text-xs font-semibold text-[#F2F7FF] truncate flex items-center gap-1.5">
                                                <UserCheck className="w-3.5 h-3.5 text-[#86DAFF] flex-shrink-0" />
                                                <span>{profileDisplayName(selectedProfile)}</span>
                                            </p>
                                            <p className="text-[11px] text-[#BDD0E2] truncate">
                                                {selectedProfile.username ? `@${selectedProfile.username} · ` : ''}
                                                ID {String(selectedProfile.id).slice(0, 8)}
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setSelectedProfile(null)}
                                            className="min-h-[44px] px-3 text-xs font-semibold text-[#86DAFF] hover:text-white rounded-lg"
                                        >
                                            Remove
                                        </button>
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
                                                className="w-full pl-9 pr-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm placeholder-[#9FB3C8] focus:border-[#1981EC] focus:outline-none"
                                            />
                                        </div>
                                        {profileSearching && (
                                            <p className="text-xs text-[#BDD0E2] flex items-center gap-1.5">
                                                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#86DAFF]" />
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
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setSelectedProfile(p);
                                                                        setProfileQuery('');
                                                                        setProfileResults([]);
                                                                        setProfileSearchError('');
                                                                    }}
                                                                    className="min-h-[44px] px-3 py-1.5 rounded-lg bg-[#0C55C0] hover:bg-[#1981EC] text-white text-xs font-semibold"
                                                                >
                                                                    Link Account
                                                                </button>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </>
                    )}

                    {/* Step 3: Membership Tier */}
                    {step === 3 && (
                        <>
                            <p className="text-sm text-[#BDD0E2] font-medium flex items-center gap-1">
                                <Shield className="w-3 h-3" /> Select Membership Tier
                            </p>

                            <div className="space-y-3">
                                {TIERS.map(tier => (
                                    <button key={tier.value} onClick={() => updateForm('membership_tier', tier.value)}
                                        className={`w-full p-4 rounded-xl border-2 text-left transition-all ${form.membership_tier === tier.value
                                            ? 'border-[#1981EC] bg-[#0C55C0]/5'
                                            : 'border-[#445E77] bg-[#040D18] hover:border-[#5A7590]'
                                            }`}>
                                        <div className="flex items-center justify-between">
                                            <div className="flex items-center gap-3">
                                                <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${form.membership_tier === tier.value ? 'border-[#1981EC] bg-[#0C55C0]' : 'border-[#9FB3C8]'
                                                    }`}>
                                                    {form.membership_tier === tier.value && <Check className="w-3 h-3 text-white" />}
                                                </div>
                                                <div>
                                                    <div className="font-semibold text-[#F2F7FF]">{tier.label}</div>
                                                    <div className="text-xs text-[#BDD0E2]">{tier.desc}</div>
                                                </div>
                                            </div>
                                            <div className="w-3 h-3 rounded-full" style={{ backgroundColor: tier.color }} />
                                        </div>
                                    </button>
                                ))}
                            </div>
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
                                    <span className="inline-block mt-1 px-3 py-1 rounded-full text-xs font-medium"
                                        style={{
                                            backgroundColor: TIERS.find(t => t.value === form.membership_tier)?.color + '20',
                                            color: TIERS.find(t => t.value === form.membership_tier)?.color
                                        }}>
                                        {TIERS.find(t => t.value === form.membership_tier)?.label} Member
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
                                    {selectedProfile && (
                                        <div className="col-span-2"><span className="text-[#9FB3C8]">Player Account:</span> <span className="text-[#86DAFF] font-medium">{profileDisplayName(selectedProfile)}{selectedProfile.username ? ` (@${selectedProfile.username})` : ''}</span></div>
                                    )}
                                </div>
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
                        <button onClick={nextStep} className="flex items-center gap-1 px-6 py-2.5 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg text-sm font-medium">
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

            {/* Front and back capture. Returns parsed fields only: the images
                are destroyed inside the modal before it calls back. */}
            <IdCaptureModal
                isOpen={showIdCapture}
                onClose={() => setShowIdCapture(false)}
                onComplete={({ fields, meta, source }) => applyIdFields(fields, meta, source)}
            />
        </div>
    );
}
