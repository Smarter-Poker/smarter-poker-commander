/**
 * Member Detail Panel - Full member profile view with PIN-protected edit
 * NO EMOJIS (per /no-emoji-commander)
 * 
 * Features:
 * - Full profile display (name, email, phone, address, DOB, ID)
 * - Expanded edit form with all fields
 * - PIN-protected save (floor, manager, dualrate, owner)
 * - Audit trail: last_edited_by + last_edited_at
 * - Bottom section: Club Status, Available Time, Comps Available
 */
import { useState, useRef, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import {
    X, User, Mail, Phone, MapPin, Calendar, CreditCard,
    Clock, FileText, Edit2, Shield, ShieldCheck, Printer,
    DollarSign, AlertTriangle, Lock, Eye, EyeOff, ScanLine, Loader2, Send, Delete,
} from 'lucide-react';
import MemberCard from './MemberCard';
import IdCaptureModal from './IdCaptureModal';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getVenueId } from '../../../lib/commander/clientAuth';
import { legibleText } from '../../../lib/commander/sdBlue';
import { PIN_PAD_KEYS, usePinPadKeys } from '../../../lib/commander/usePinPadKeys';
import { HARDWARE_SCAN_EVENT } from '../../../lib/commander/hardwareWedgeState';

const TIER_COLORS = { daily: '#1054AE', weekly: '#1054AE', monthly: '#1054AE', yearly: '#1054AE' };
const TIER_LABELS = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' };
const STATUS_COLORS = { active: '#1054AE', suspended: '#EF4444', expired: '#9FB3C8', banned: '#DC2626', self_excluded: '#DC2626' };

const US_STATES = [
    'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA',
    'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
    'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT',
    'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
    'PR', 'VI', 'GU', 'AS', 'MP',
    'AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT',
];

function collapseCanvas(canvas) {
    if (!canvas) return;
    try {
        canvas.width = 0;
        canvas.height = 0;
    } catch (_err) {
        // Already detached.
    }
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

function sanitizeOptionalText(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
}

function toDateInputValue(value) {
    if (!value) return '';
    const str = String(value).trim();
    if (!str) return '';
    const dateOnly = str.match(/^(\d{4}-\d{2}-\d{2})/);
    if (dateOnly) return dateOnly[1];
    const parsed = new Date(str);
    if (Number.isNaN(parsed.getTime())) return '';
    const yyyy = parsed.getUTCFullYear();
    const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(parsed.getUTCDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

function formatDateOfBirth(value) {
    if (!value) return 'No DOB On File';
    const str = String(value).trim();
    if (!str) return 'No DOB On File';
    const dateOnly = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    const parsed = dateOnly
        ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
        : new Date(str);
    if (Number.isNaN(parsed.getTime())) return 'No DOB On File';
    return parsed.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

function formatShortDate(value) {
    if (!value) return '';
    const str = String(value).trim();
    if (!str) return '';
    const dateOnly = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    const parsed = dateOnly
        ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
        : new Date(str);
    if (Number.isNaN(parsed.getTime())) return '';
    return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function buildEditForm(source) {
    if (!source) return {};
    const addr = source.address || {};
    return {
        first_name: source.first_name || '',
        last_name: source.last_name || '',
        email: source.email || '',
        phone: source.phone || '',
        date_of_birth: toDateInputValue(source.date_of_birth),
        id_type: source.id_type || 'drivers_license',
        id_number: source.id_number || '',
        id_state: source.id_state || '',
        id_expiry: toDateInputValue(source.id_expiry),
        address_street: addr.street || '',
        address_city: addr.city || '',
        address_state: addr.state || '',
        address_zip: addr.zip || '',
        membership_tier: source.membership_tier || 'daily',
        membership_status: source.membership_status || 'active',
        notes: source.notes || '',
    };
}

const CR80_PHOTO_PREF_KEY = 'commander_card_cr80_photo';
const INVITE_ERROR_FALLBACK = 'Could Not Send Smarter.Poker Invite';
const DUPLICATE_LINK_ERROR_FALLBACK = 'That Smarter.Poker Account Is Already Linked To Another Member In This Room';
const PRINT_CARD_ERROR_FALLBACK = 'Could Not Print Member Card. Please Try Again.';
const RESTRICTED_MEMBER_STATUSES = ['banned', 'suspended', 'self_excluded'];
const CASHIER_VIEW_ROLES = ['owner', 'manager', 'admin', 'gm', 'dualrate', 'floor', 'cashier'];
const MANAGER_ROLES = ['owner', 'manager', 'admin'];
const MANAGER_ONLY_BALANCE_FIELDS = [
    'time_balance_minutes',
    'comp_balance',
    'comp_lifetime_earned',
    'comp_lifetime_redeemed',
];
const PIN_LENGTH = 4;
const PIN_DIGITS_REGEX = /^\d{4}$/;
const PIN_REQUIRED_MESSAGE = 'Enter Your 4-Digit Staff PIN';
const ID_VIEW_PIN_REQUIRED_MESSAGE = 'Enter 4-Digit Owner / Supervisor PIN';
const PIN_SERVER_ERROR_MESSAGE = 'Server Error Checking PIN. Try Again.';
const PIN_RATE_LIMIT_FALLBACK = 'Too Many Attempts. Try Again Shortly.';
const ID_VIEW_AUTO_HIDE_SECONDS = 60;
const ID_VIEW_AUTH_ERROR_FALLBACK = 'Owner Or Supervisor PIN Required To View ID Images.';

function sanitizePinDigits(raw) {
    return String(raw ?? '').replace(/\D/g, '').slice(0, PIN_LENGTH);
}

function isValidStaffPin(pin) {
    return typeof pin === 'string' && PIN_DIGITS_REGEX.test(pin);
}

function shouldUpdateMemberIdExpiry(currentExpiryRaw, scannedExpiryRaw, now = new Date()) {
    const scannedExpiry = toDateInputValue(scannedExpiryRaw);
    if (!scannedExpiry || !/^\d{4}-\d{2}-\d{2}$/.test(scannedExpiry)) return null;
    const ref = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    const todayIso = `${ref.getFullYear()}-${String(ref.getMonth() + 1).padStart(2, '0')}-${String(ref.getDate()).padStart(2, '0')}`;
    if (scannedExpiry < todayIso) return null;
    const currentExpiry = toDateInputValue(currentExpiryRaw);
    if (!currentExpiry) return scannedExpiry;
    if (currentExpiry < todayIso || scannedExpiry > currentExpiry) return scannedExpiry;
    return null;
}

const SMS_REASON_LABELS = {
    sms_suppressed: 'Carrier Refused This Number',
    sms_opted_out: 'Player Opted Out Of SMS',
    sms_rate_limited: 'Hourly SMS Limit Reached',
    venue_sms_disabled: 'Venue SMS Disabled In Settings',
    destination_blocked: 'Destination Country Not Supported',
    invalid_phone: 'Invalid Phone Number',
    missing_phone: 'No Phone Number On File',
    sms_unconfigured: 'SMS Provider Not Configured',
    suppression_check_failed: 'SMS Safety Check Unavailable',
    preferences_check_failed: 'SMS Preference Check Unavailable',
    rate_limit_unavailable: 'SMS Rate Limiter Unavailable',
    sms_send_failed: 'SMS Delivery Failed',
    sms_network_error: 'SMS Delivery Failed',
};

function describeSmsReason(reason) {
    const normalized = typeof reason === 'string' ? reason.trim().toLowerCase() : '';
    if (!normalized || normalized === 'not_requested' || normalized === 'sms_not_requested') {
        return '';
    }
    return SMS_REASON_LABELS[normalized] || 'SMS Delivery Failed';
}

function hasActiveSelfExclusionNote(notes, nowMs = Date.now()) {
    if (typeof notes !== 'string' || !notes) return false;
    const matches = notes.matchAll(/\[SELF_EXCLUSION(?::([^\]]*))?\]/gi);
    for (const match of matches) {
        const body = match[1] || '';
        const untilMatch = body.match(/\buntil=([^\s;,\]]+)/i);
        if (!untilMatch) return true;
        const untilMs = Date.parse(untilMatch[1]);
        if (Number.isNaN(untilMs) || untilMs > nowMs) return true;
    }
    return false;
}

function isMemberInviteRestricted(member, isExcluded = false, nowMs = Date.now()) {
    if (isExcluded === true) return true;
    if (!member) return true;
    const statusLower = String(member.membership_status || '').trim().toLowerCase();
    if (RESTRICTED_MEMBER_STATUSES.includes(statusLower)) return true;
    if (hasActiveSelfExclusionNote(member.notes, nowMs)) return true;
    return false;
}

function readCr80PhotoPref() {
    try {
        if (typeof localStorage === 'undefined') return true;
        return localStorage.getItem(CR80_PHOTO_PREF_KEY) !== 'false';
    } catch (_err) {
        return true;
    }
}

function writeCr80PhotoPref(next) {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(CR80_PHOTO_PREF_KEY, next ? 'true' : 'false');
        }
    } catch (_err) {
        // Ignore storage quota or restricted context errors.
    }
}

function mergeMemberPatch(baseMember, patchMember) {
    const base = isPlainObject(baseMember) ? baseMember : {};
    if (!isPlainObject(patchMember)) return base;
    const merged = { ...base };
    for (const [key, val] of Object.entries(patchMember)) {
        if (val !== undefined) merged[key] = val;
    }
    return merged;
}

function resolveResendInviteOutcome(resOk, json) {
    if (!resOk || !json?.success) {
        return {
            ok: false,
            notice: {
                tone: 'err',
                text: extractError(json, INVITE_ERROR_FALLBACK),
            },
            linkedMember: null,
        };
    }

    const data = apiData(json);
    const emailSent = Boolean(data.email_sent);
    const smsSent = Boolean(data.sms_sent);
    const smsReason = typeof data.sms_reason === 'string' ? data.sms_reason.trim().toLowerCase() : '';
    const emailReason = typeof data.email_reason === 'string' ? data.email_reason.trim().toLowerCase() : '';
    const smsLabel = describeSmsReason(smsReason);

    if (data.mode === 'linked_existing') {
        if (data.linked === false) {
            return {
                ok: false,
                notice: {
                    tone: 'err',
                    text: extractError(data, extractError(json, DUPLICATE_LINK_ERROR_FALLBACK)),
                },
                linkedMember: null,
            };
        }

        let linkedMember = isPlainObject(data.member) ? { ...data.member } : null;
        if (isPlainObject(data.linked_profile)) {
            linkedMember = linkedMember
                ? { ...linkedMember, linked_profile: data.linked_profile }
                : { linked_profile: data.linked_profile };
        }

        if (emailSent && smsSent) {
            return {
                ok: true,
                notice: {
                    tone: 'ok',
                    text: 'Existing Smarter.Poker Account Linked & Club Added (Email & SMS Sent)',
                },
                linkedMember,
            };
        }

        if (emailSent) {
            return {
                ok: true,
                notice: {
                    tone: 'ok',
                    text: smsLabel
                        ? `Existing Smarter.Poker Account Linked & Club Added (Email Sent; SMS Not Sent: ${smsLabel})`
                        : 'Existing Smarter.Poker Account Linked & Club Added (Email Sent)',
                },
                linkedMember,
            };
        }

        if (smsSent) {
            return {
                ok: true,
                notice: {
                    tone: 'warn',
                    text: 'Existing Smarter.Poker Account Linked & Club Added (SMS Sent; Email Delivery Failed)',
                },
                linkedMember,
            };
        }

        return {
            ok: true,
            notice: {
                tone: 'warn',
                text: smsLabel
                    ? `Existing Smarter.Poker Account Linked & Club Added (Notification Delivery Failed; SMS Not Sent: ${smsLabel})`
                    : 'Existing Smarter.Poker Account Linked & Club Added (Notification Delivery Failed)',
            },
            linkedMember,
        };
    }

    if (emailSent && smsSent) {
        return {
            ok: true,
            notice: { tone: 'ok', text: 'Smarter.Poker Invite Sent By Email & SMS' },
            linkedMember: null,
        };
    }

    if (emailSent) {
        return {
            ok: true,
            notice: {
                tone: 'ok',
                text: smsLabel
                    ? `Smarter.Poker Invite Emailed (SMS Not Sent: ${smsLabel})`
                    : 'Smarter.Poker Invite Emailed',
            },
            linkedMember: null,
        };
    }

    if (smsSent) {
        return {
            ok: true,
            notice: {
                tone: 'warn',
                text: 'Smarter.Poker Invite Texted (Email Delivery Failed)',
            },
            linkedMember: null,
        };
    }

    if (emailReason === 'email_unconfigured' && (!smsLabel || smsReason === 'sms_unconfigured')) {
        return {
            ok: true,
            notice: {
                tone: 'warn',
                text: 'Invite Link Created, But Email & SMS Providers Are Not Configured',
            },
            linkedMember: null,
        };
    }

    const failureParts = [];
    if (emailReason === 'email_unconfigured') {
        failureParts.push('Email Provider Not Configured');
    }
    if (smsLabel) {
        failureParts.push(`SMS Not Sent: ${smsLabel}`);
    }
    return {
        ok: false,
        notice: {
            tone: 'err',
            text: failureParts.length > 0
                ? `Invite Link Could Not Be Delivered Right Now (${failureParts.join('; ')})`
                : 'Invite Link Could Not Be Delivered Right Now',
        },
        linkedMember: null,
    };
}

function formatMemberRouteName(member) {
    return [member?.first_name, member?.last_name].filter(Boolean).join(' ').trim();
}

function navigateCommanderRoute(url, { router, onNavigate } = {}) {
    if (typeof url !== 'string' || !url.startsWith('/commander/')) return false;
    if (typeof onNavigate === 'function') {
        onNavigate(url);
        return true;
    }
    if (router && typeof router.push === 'function') {
        const result = router.push(url);
        if (result && typeof result.catch === 'function') {
            result.catch(() => {});
        }
        return true;
    }
    return false;
}

function requiresManagerPinForEdit(member, form) {
    if (!isPlainObject(form)) return false;
    const existingTier = String(member?.membership_tier || 'daily').trim().toLowerCase();
    const nextTier = String(form.membership_tier || 'daily').trim().toLowerCase();
    if (nextTier !== existingTier) return true;

    const existingStatus = String(member?.membership_status || 'active').trim().toLowerCase();
    const nextStatus = String(form.membership_status || 'active').trim().toLowerCase();
    if (
        nextStatus !== existingStatus
        && (RESTRICTED_MEMBER_STATUSES.includes(nextStatus) || RESTRICTED_MEMBER_STATUSES.includes(existingStatus))
    ) {
        return true;
    }

    for (const field of MANAGER_ONLY_BALANCE_FIELDS) {
        if (form[field] !== undefined && form[field] !== member?.[field]) {
            return true;
        }
    }

    return false;
}

function classifyMemberPinResponse(status, pinJson) {
    if (status >= 500) {
        return {
            ok: false,
            kind: 'server_error',
            preservePin: true,
            error: PIN_SERVER_ERROR_MESSAGE,
        };
    }

    if (status === 429) {
        return {
            ok: false,
            kind: 'rate_limited',
            preservePin: true,
            error: extractError(pinJson, PIN_RATE_LIMIT_FALLBACK),
        };
    }

    if (status < 200 || status >= 300 || !pinJson?.success) {
        return {
            ok: false,
            kind: 'http_error',
            preservePin: false,
            error: extractError(pinJson, `PIN Verification Failed (${status})`),
        };
    }

    const pinData = apiData(pinJson);
    if (!pinData.valid) {
        return {
            ok: false,
            kind: 'invalid_pin',
            preservePin: false,
            error: extractError(pinJson, 'Invalid PIN'),
        };
    }

    return {
        ok: true,
        kind: 'valid',
        preservePin: false,
        pinData,
    };
}

function formatMemberIdSummary(activeMember, canViewIdImages = false) {
    if (!isPlainObject(activeMember)) return 'No ID On File';
    const idTypeLabel = (activeMember.id_type || 'ID').replace(/_/g, ' ');
    const stateSuffix = activeMember.id_state ? ` (${activeMember.id_state})` : '';
    const maskedId = sanitizeOptionalText(activeMember.id_number_masked);
    const rawId = sanitizeOptionalText(activeMember.id_number);
    const hasIdEvidence = Boolean(
        activeMember.has_id_on_file
        || activeMember.has_id_front
        || activeMember.has_id_back
        || rawId
        || activeMember.id_front_storage_path
        || activeMember.id_back_storage_path
        || activeMember.id_images_captured_at,
    );

    if (!canViewIdImages) {
        if (maskedId) return `${idTypeLabel} - ${maskedId}${stateSuffix}`;
        if (hasIdEvidence) return `${idTypeLabel}${stateSuffix} - ID On File`;
        if (activeMember.id_state || activeMember.id_expiry) {
            return `${idTypeLabel}${stateSuffix} - ID Number Not Recorded`;
        }
        return 'No ID On File';
    }

    if (rawId) return `${idTypeLabel} - ${rawId}${stateSuffix}`;
    if (maskedId) return `${idTypeLabel} - ${maskedId}${stateSuffix}`;
    if (activeMember.has_id_on_file) return `${idTypeLabel}${stateSuffix} - ID On File`;
    if (
        activeMember.id_state
        || activeMember.id_expiry
        || activeMember.id_front_storage_path
        || activeMember.id_back_storage_path
        || activeMember.has_id_front
        || activeMember.has_id_back
    ) {
        return `${idTypeLabel}${stateSuffix} - ID Number Not Recorded`;
    }
    return 'No ID On File';
}

function classifyIdViewAuthorizeResponse(status, authJson, fallbackViewerName = '') {
    if (status >= 500) {
        return {
            ok: false,
            preservePin: true,
            error: PIN_SERVER_ERROR_MESSAGE,
        };
    }
    if (status === 429) {
        return {
            ok: false,
            preservePin: true,
            error: extractError(authJson, PIN_RATE_LIMIT_FALLBACK),
        };
    }
    if (status < 200 || status >= 300 || !authJson?.success) {
        return {
            ok: false,
            preservePin: false,
            error: extractError(authJson, ID_VIEW_AUTH_ERROR_FALLBACK),
        };
    }

    const payload = apiData(authJson);
    const viewToken = sanitizeOptionalText(payload.view_token) || sanitizeOptionalText(authJson?.view_token);
    if (!viewToken) {
        return {
            ok: false,
            preservePin: false,
            error: extractError(authJson, ID_VIEW_AUTH_ERROR_FALLBACK),
        };
    }

    const verifierName = (
        sanitizeOptionalText(payload.verifier_name)
        || sanitizeOptionalText(payload.staff_name)
        || sanitizeOptionalText(payload.verified_by)
        || sanitizeOptionalText(authJson?.verifier_name)
        || sanitizeOptionalText(fallbackViewerName)
        || 'Authorized Supervisor'
    );

    const rawTtl = Number(payload.expires_in_seconds ?? payload.ttl_seconds);
    const ttlSeconds = Number.isFinite(rawTtl) && rawTtl >= 5
        ? Math.min(ID_VIEW_AUTO_HIDE_SECONDS, Math.round(rawTtl))
        : ID_VIEW_AUTO_HIDE_SECONDS;

    return {
        ok: true,
        preservePin: false,
        viewToken,
        verifierName,
        ttlSeconds,
    };
}

function drawIdImageWatermark(ctx, width, height, verifierName, now = new Date()) {
    if (!ctx || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return '';
    }
    const name = sanitizeOptionalText(verifierName) || 'Authorized Supervisor';
    const stamp = now instanceof Date && !Number.isNaN(now.getTime())
        ? now.toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
        })
        : '';
    const text = stamp ? `Viewed By ${name} \u2022 ${stamp}` : `Viewed By ${name}`;
    const fontSize = Math.max(16, Math.round(Math.min(width, height) * 0.045));

    ctx.save();
    ctx.font = `600 ${fontSize}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = Math.max(2, Math.round(fontSize * 0.14));
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
    ctx.translate(width / 2, height / 2);
    ctx.rotate(-Math.PI / 6);

    const measuredWidth = typeof ctx.measureText === 'function'
        ? (ctx.measureText(text)?.width || text.length * fontSize * 0.56)
        : text.length * fontSize * 0.56;
    const stepX = Math.max(Math.round(measuredWidth + fontSize * 3), Math.round(width * 0.65));
    const stepY = Math.max(Math.round(fontSize * 3.8), Math.round(height * 0.28));
    const span = Math.ceil(Math.hypot(width, height));

    let rowIdx = 0;
    for (let y = -span; y <= span; y += stepY) {
        const xOffset = (rowIdx % 2) * Math.round(stepX / 2);
        for (let x = -span; x <= span; x += stepX) {
            if (typeof ctx.strokeText === 'function') {
                ctx.strokeText(text, x + xOffset, y);
            }
            ctx.fillText(text, x + xOffset, y);
        }
        rowIdx += 1;
    }
    ctx.restore();
    return text;
}

// Defined at module scope so React never remounts inputs on every keystroke
function Field({ label, children }) {
    return (
        <div>
            <label className="block text-xs text-[#BDD0E2] mb-1 font-medium">{label}</label>
            {children}
        </div>
    );
}

export default function MemberDetailPanel({
    member,
    venueName,
    onClose,
    onUpdate,
    onPrepareIdCapture,
    onReleaseFaceReader,
    onOpenIdScanner = null,
    onNavigate,
    onPrintCard,
    onReplaceLostCard = null,
    isExcluded = false,
    canResendInvite = true,
    printFormat = '80mm',
    cardTheme = 'light',
    canViewIdImages = false,
    canCaptureIdImages = true,
    viewerName = '',
}) {
    const router = useRouter();
    const [fullMember, setFullMember] = useState(member || null);
    const [detailLoaded, setDetailLoaded] = useState(false);
    const [editing, setEditing] = useState(false);
    const [editForm, setEditForm] = useState({});
    const [saving, setSaving] = useState(false);
    const [showCard, setShowCard] = useState(false);
    const [printCardError, setPrintCardError] = useState('');
    const [resendingInvite, setResendingInvite] = useState(false);
    const [inviteNotice, setInviteNotice] = useState(null);
    const [includeSmsInvite, setIncludeSmsInvite] = useState(true);
    const [includeCr80Photo, setIncludeCr80Photo] = useState(() => readCr80PhotoPref());
    const resendingInviteRef = useRef(false);
    const resendReqIdRef = useRef(0);
    const printCardReqIdRef = useRef(0);
    const idUploadReqIdRef = useRef(0);
    const idViewReqIdRef = useRef(0);
    const pinSaveReqIdRef = useRef(0);
    const idCapturePrepReqIdRef = useRef(0);

    // PIN verification
    const [showPinModal, setShowPinModal] = useState(false);
    const [pinValue, setPinValue] = useState('');
    const [pinError, setPinError] = useState('');
    const [pinLoading, setPinLoading] = useState(false);
    const pinInputRef = useRef(null);
    const verifyPinAndSaveRef = useRef(null);

    // Private Club ID Images & Waiver Signature (canvas-only rendering; zero object URLs,
    // zero downloads; Owner/Supervisor PIN-gated view token held strictly in volatile memory)
    const [showIdImages, setShowIdImages] = useState(false);
    const [loadingIdImages, setLoadingIdImages] = useState(false);
    const [uploadingIdImages, setUploadingIdImages] = useState(false);
    const [idImagesError, setIdImagesError] = useState('');
    const [idImagesNotice, setIdImagesNotice] = useState('');
    const [idImageSides, setIdImageSides] = useState({ front: false, back: false, waiver: false });
    const [idImagesReloadKey, setIdImagesReloadKey] = useState(0);
    const [showIdCapture, setShowIdCapture] = useState(false);
    const [showIdViewPin, setShowIdViewPin] = useState(false);
    const [idViewPin, setIdViewPin] = useState('');
    const [idViewPinError, setIdViewPinError] = useState('');
    const [idViewPinLoading, setIdViewPinLoading] = useState(false);
    const [idViewSecondsLeft, setIdViewSecondsLeft] = useState(0);
    const [showRescanConfirm, setShowRescanConfirm] = useState(false);
    const frontIdCanvasRef = useRef(null);
    const backIdCanvasRef = useRef(null);
    const waiverIdCanvasRef = useRef(null);
    const idViewTokenRef = useRef(null);
    const idViewVerifierRef = useRef('');
    const idViewTtlRef = useRef(ID_VIEW_AUTO_HIDE_SECONDS);
    const idViewPinInputRef = useRef(null);
    const mountedRef = useRef(true);
    const memberRef = useRef(member);
    memberRef.current = member;
    const activeMemberRef = useRef(fullMember || member || null);
    activeMemberRef.current = fullMember || member || null;
    const prevMemberIdRef = useRef(undefined);
    const memberId = member?.id || null;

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

    const navigateToRoute = useCallback((url) => {
        if (navigateCommanderRoute(url, { router, onNavigate })) {
            onClose?.();
        }
    }, [router, onNavigate, onClose]);

    // Always wipe volatile ID view token and collapse ID image canvases on unmount.
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            resendReqIdRef.current += 1;
            printCardReqIdRef.current += 1;
            idUploadReqIdRef.current += 1;
            idViewReqIdRef.current += 1;
            pinSaveReqIdRef.current += 1;
            idCapturePrepReqIdRef.current += 1;
            resendingInviteRef.current = false;
            idViewTokenRef.current = null;
            idViewVerifierRef.current = '';
            collapseCanvas(frontIdCanvasRef.current);
            collapseCanvas(backIdCanvasRef.current);
            collapseCanvas(waiverIdCanvasRef.current);
        };
    }, []);

    // Hydrate full member detail (list endpoint strips date_of_birth and id_number).
    // Full UI reset ONLY runs when member?.id actually changes, never on same-member
    // prop updates (onUpdate / SWR focus revalidation).
    useEffect(() => {
        const currentProp = memberRef.current || null;
        const idChanged = prevMemberIdRef.current !== memberId;
        prevMemberIdRef.current = memberId;

        if (idChanged) {
            resendReqIdRef.current += 1;
            printCardReqIdRef.current += 1;
            idUploadReqIdRef.current += 1;
            idViewReqIdRef.current += 1;
            pinSaveReqIdRef.current += 1;
            idCapturePrepReqIdRef.current += 1;
            resendingInviteRef.current = false;
            idViewTokenRef.current = null;
            idViewVerifierRef.current = '';
            idViewTtlRef.current = ID_VIEW_AUTO_HIDE_SECONDS;
            setFullMember(currentProp);
            setEditForm(buildEditForm(currentProp));
            setDetailLoaded(false);
            setEditing(false);
            setSaving(false);
            setShowPinModal(false);
            setPinValue('');
            setPinError('');
            setPinLoading(false);
            setShowIdImages(false);
            setLoadingIdImages(false);
            setUploadingIdImages(false);
            setShowIdViewPin(false);
            setIdViewPin('');
            setIdViewPinError('');
            setIdViewPinLoading(false);
            setIdViewSecondsLeft(0);
            setShowRescanConfirm(false);
            setShowIdCapture(false);
            setIdImagesError('');
            setIdImagesNotice('');
            setResendingInvite(false);
            setInviteNotice(null);
            setIncludeSmsInvite(true);
            setPrintCardError('');
            collapseIdImageCanvases();
        }
        if (!memberId) return undefined;

        const controller = new AbortController();
        let active = true;
        commanderFetch(`/api/commander/members/${encodeURIComponent(memberId)}`, { signal: controller.signal })
            .then(async (res) => {
                const json = await res.json().catch(() => null);
                if (!active || !res.ok || !json?.success) return;
                const detailed = apiData(json).member;
                if (detailed) {
                    setFullMember((prev) => (prev && prev.id === detailed.id ? { ...prev, ...detailed } : detailed));
                    setDetailLoaded(true);
                }
            })
            .catch((err) => {
                if (err?.name !== 'AbortError') {
                    console.warn('Member detail fetch error:', err?.message || err);
                }
            });

        return () => {
            active = false;
            controller.abort();
        };
    }, [memberId, collapseIdImageCanvases]);

    // Merge parent updates for the SAME member without resetting open viewers, notices, or edit state.
    useEffect(() => {
        if (!member || !member.id || prevMemberIdRef.current !== member.id) return;
        setFullMember((prev) => {
            if (!prev || prev.id !== member.id) return member;
            const next = { ...prev };
            for (const [key, val] of Object.entries(member)) {
                if (val !== undefined) next[key] = val;
            }
            return next;
        });
    }, [member]);

    // Keep editForm synchronized with latest hydrated/updated member data when not actively editing.
    useEffect(() => {
        if (!editing && fullMember) {
            setEditForm(buildEditForm(fullMember));
        }
    }, [fullMember, editing]);

    const activeMemberId = (fullMember || member)?.id || null;
    const activeFrontPath = (fullMember || member)?.id_front_storage_path || null;
    const activeBackPath = (fullMember || member)?.id_back_storage_path || null;
    const activeWaiverPath = (fullMember || member)?.waiver_signature_storage_path || null;
    const activeHasFront = Boolean(activeFrontPath || (fullMember || member)?.has_id_front);
    const activeHasBack = Boolean(activeBackPath || (fullMember || member)?.has_id_back);
    const activeHasWaiver = Boolean(activeWaiverPath || (fullMember || member)?.has_waiver_signature);
    const activeCapturedAt = (fullMember || member)?.id_images_captured_at || null;
    const idImageAvailabilityRef = useRef({
        hasFront: false,
        hasBack: false,
        hasWaiver: false,
        capturedAt: null,
    });
    idImageAvailabilityRef.current = {
        hasFront: activeHasFront,
        hasBack: activeHasBack,
        hasWaiver: activeHasWaiver,
        capturedAt: activeCapturedAt,
    };

    // Immediately wipe any open ID viewer if permission is revoked.
    useEffect(() => {
        if (!canViewIdImages && (showIdImages || showIdViewPin || idViewTokenRef.current)) {
            clearIdImageViewer();
        }
    }, [canViewIdImages, showIdImages, showIdViewPin, clearIdImageViewer]);

    // 60-second auto-hide countdown + instant tab-switch / window-blur canvas wipe.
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

    // Fetch and paint private Club ID Images & Waiver Signature onto ephemeral watermarked
    // canvases when unlocked; read availability flags via ref so background hydration does
    // not re-fetch /id-images or log duplicate id_image_viewed audit events.
    useEffect(() => {
        const viewToken = idViewTokenRef.current;
        if (!canViewIdImages || !showIdImages || editing || !activeMemberId || !viewToken) {
            collapseIdImageCanvases();
            setLoadingIdImages(false);
            return undefined;
        }

        const frontCanvas = frontIdCanvasRef.current;
        const backCanvas = backIdCanvasRef.current;
        const waiverCanvas = waiverIdCanvasRef.current;
        const controller = new AbortController();
        const activeVerifier = idViewVerifierRef.current || viewerName || 'Authorized Supervisor';
        let active = true;
        setLoadingIdImages(true);
        setIdImagesError('');
        collapseCanvas(frontCanvas);
        collapseCanvas(backCanvas);
        collapseCanvas(waiverCanvas);

        const avail = idImageAvailabilityRef.current;
        const sidesToFetch = [];
        if (avail.hasFront || (!avail.hasBack && !avail.hasWaiver && avail.capturedAt)) sidesToFetch.push('front');
        if (avail.hasBack || (!avail.hasFront && !avail.hasWaiver && avail.capturedAt)) sidesToFetch.push('back');
        if (avail.hasWaiver) sidesToFetch.push('waiver');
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
                const errJson = await res.json().catch(() => null);
                return {
                    ok: false,
                    unauthorized: res.status === 401 || res.status === 403,
                    error: extractError(errJson, `Failed To Load Club ID Images (${res.status})`),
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
                    setIdImagesError(firstError || ID_VIEW_AUTH_ERROR_FALLBACK);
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
    }, [canViewIdImages, showIdImages, editing, activeMemberId, idImagesReloadKey, viewerName, collapseIdImageCanvases, clearIdImageViewer]);

    const handlePanelClose = useCallback(() => {
        clearIdImageViewer();
        setShowRescanConfirm(false);
        setShowIdCapture(false);
        onClose();
    }, [clearIdImageViewer, onClose]);

    const handleOpenIdCapture = useCallback(() => {
        clearIdImageViewer();
        setShowRescanConfirm(false);
        setIdImagesError('');
        setIdImagesNotice('');
        const targetMemberId = activeMemberId;
        const reqId = ++idCapturePrepReqIdRef.current;
        if (typeof onPrepareIdCapture === 'function') {
            Promise.resolve()
                .then(() => onPrepareIdCapture())
                .catch(() => {})
                .finally(() => {
                    if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || idCapturePrepReqIdRef.current !== reqId) return;
                    setShowIdCapture(true);
                });
            return;
        }
        setShowIdCapture(true);
    }, [activeMemberId, clearIdImageViewer, onPrepareIdCapture]);

    const handleRequestIdCapture = useCallback(() => {
        if (!canCaptureIdImages) return;
        setShowIdViewPin(false);
        setIdViewPin('');
        setIdViewPinError('');
        setIdImagesError('');
        setIdImagesNotice('');
        if (activeHasFront || activeHasBack || activeCapturedAt) {
            setShowRescanConfirm(true);
            return;
        }
        handleOpenIdCapture();
    }, [canCaptureIdImages, activeHasFront, activeHasBack, activeCapturedAt, handleOpenIdCapture]);

    // Hardware keyboard support while the 4-digit Staff PIN modal is open
    // (seamlessly works alongside the on-screen touch 0-9 keypad).
    useEffect(() => {
        if (!showPinModal || typeof window === 'undefined') return undefined;
        const onEscape = (e) => {
            if (e.key !== 'Escape' || pinLoading) return;
            e.preventDefault();
            setShowPinModal(false);
            setPinValue('');
            setPinError('');
        };
        window.addEventListener('keydown', onEscape);
        return () => window.removeEventListener('keydown', onEscape);
    }, [showPinModal, pinLoading]);
    // Digits typed while the PIN box is not focused. One keyboard for every PIN pad:
    // a card or badge scan never leaves digits here (usePinPadKeys).
    usePinPadKeys({
        active: showPinModal,
        busy: pinLoading,
        digits: pinValue,
        onDigits: (next) => { setPinValue(next); setPinError(''); },
        onSubmit: () => verifyPinAndSaveRef.current?.(),
        length: PIN_LENGTH,
    });
    // A card scanned into a focused PIN box types its digits there: the scan takes them back.
    useEffect(() => {
        const clearPins = () => { setPinValue(''); setIdViewPin(''); };
        window.addEventListener(HARDWARE_SCAN_EVENT, clearPins);
        return () => window.removeEventListener(HARDWARE_SCAN_EVENT, clearPins);
    }, []);

    const handleAuthorizeIdView = useCallback(async () => {
        if (!canViewIdImages || !activeMemberId || idViewPinLoading) return;
        if (!isValidStaffPin(idViewPin)) {
            setIdViewPinError(ID_VIEW_PIN_REQUIRED_MESSAGE);
            return;
        }
        const targetMemberId = activeMemberId;
        const reqId = ++idViewReqIdRef.current;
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
            const authJson = await res.json().catch(() => null);
            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || idViewReqIdRef.current !== reqId) return;

            const outcome = classifyIdViewAuthorizeResponse(res.status, authJson, viewerName);
            if (!outcome.ok) {
                if (!outcome.preservePin) setIdViewPin('');
                setIdViewPinError(outcome.error);
                return;
            }

            idViewTokenRef.current = outcome.viewToken;
            idViewVerifierRef.current = outcome.verifierName;
            idViewTtlRef.current = outcome.ttlSeconds;
            setIdViewPin('');
            setIdViewPinError('');
            setShowIdViewPin(false);
            setIdViewSecondsLeft(outcome.ttlSeconds);
            setShowIdImages(true);
        } catch (err) {
            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || idViewReqIdRef.current !== reqId) return;
            setIdViewPinError(err?.message || PIN_SERVER_ERROR_MESSAGE);
        } finally {
            if (mountedRef.current && prevMemberIdRef.current === targetMemberId && idViewReqIdRef.current === reqId) {
                setIdViewPinLoading(false);
            }
        }
    }, [canViewIdImages, activeMemberId, idViewPinLoading, idViewPin, viewerName]);

    const handleIdCaptureComplete = useCallback(async ({ fields = null, idImages = null, portraitPhotoUrl = null } = {}) => {
        const current = fullMember || member;
        if (!current?.id) return;
        const targetMemberId = current.id;
        const hasImages = Boolean(idImages && (idImages.front || idImages.back));
        const decodedFields = isPlainObject(fields) ? fields : {};
        const validPortrait = typeof portraitPhotoUrl === 'string' && portraitPhotoUrl.trim()
            ? portraitPhotoUrl.trim()
            : '';

        // Populate only missing member identity fields (plus renewed expiry when
        // current expiry is missing or already expired); never overwrite existing
        // non-empty values. When id_number_masked is present in the hydrated record,
        // trust it directly (null means no ID number is recorded even if images exist).
        const missingPatch = {};
        const hasMaskedField = current.id_number_masked !== undefined;
        const isIdNumberMissing = hasMaskedField
            ? (!sanitizeOptionalText(current.id_number) && !sanitizeOptionalText(current.id_number_masked))
            : (!sanitizeOptionalText(current.id_number) && !current.has_id_on_file);
        if (isIdNumberMissing) {
            const nextIdNumber = sanitizeOptionalText(decodedFields.id_number);
            if (nextIdNumber) missingPatch.id_number = nextIdNumber;
        }
        if (!sanitizeDateField(current.date_of_birth)) {
            const nextDob = sanitizeDateField(decodedFields.date_of_birth);
            if (nextDob) missingPatch.date_of_birth = nextDob;
        }
        if (!sanitizeOptionalText(current.id_state)) {
            const nextIdState = sanitizeOptionalText(decodedFields.id_state);
            if (nextIdState) missingPatch.id_state = nextIdState;
        }
        const nextExpiry = shouldUpdateMemberIdExpiry(current.id_expiry, decodedFields.id_expiry);
        if (nextExpiry) {
            missingPatch.id_expiry = nextExpiry;
        }
        if (!sanitizeOptionalText(current.photo_url) && validPortrait) {
            missingPatch.photo_url = validPortrait;
        }
        const hasMissingPatch = Object.keys(missingPatch).length > 0;

        if (!hasImages && !hasMissingPatch) {
            setIdImagesError('No ID Images Were Captured. Please Try Again.');
            return;
        }

        const reqId = ++idUploadReqIdRef.current;
        setUploadingIdImages(true);
        setIdImagesError('');
        setIdImagesNotice('');
        try {
            let merged = { ...current };
            let savedImages = false;
            let savedDetails = false;
            let detailsWarning = '';

            if (hasImages) {
                const res = await commanderFetch(
                    `/api/commander/members/${encodeURIComponent(targetMemberId)}/id-images`,
                    {
                        method: 'POST',
                        body: JSON.stringify(idImages),
                    },
                );
                const json = await res.json().catch(() => null);
                if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || idUploadReqIdRef.current !== reqId) return;
                if (!res.ok || !json?.success) {
                    setIdImagesError(extractError(json, `Failed To Save Club ID Images (${res.status})`));
                    return;
                }
                const payload = apiData(json);
                const metaSource = isPlainObject(payload.member) ? payload.member : payload;
                if (metaSource.id_front_storage_path !== undefined) {
                    merged.id_front_storage_path = metaSource.id_front_storage_path;
                }
                if (metaSource.id_back_storage_path !== undefined) {
                    merged.id_back_storage_path = metaSource.id_back_storage_path;
                }
                if (metaSource.waiver_signature_storage_path !== undefined) {
                    merged.waiver_signature_storage_path = metaSource.waiver_signature_storage_path;
                }
                if (metaSource.id_images_captured_at !== undefined) {
                    merged.id_images_captured_at = metaSource.id_images_captured_at;
                }
                if (metaSource.has_front !== undefined) {
                    merged.has_id_front = Boolean(metaSource.has_front);
                }
                if (metaSource.has_back !== undefined) {
                    merged.has_id_back = Boolean(metaSource.has_back);
                }
                if (metaSource.has_waiver !== undefined) {
                    merged.has_waiver_signature = Boolean(metaSource.has_waiver);
                }
                if (metaSource.has_front || metaSource.has_back) {
                    merged.has_id_on_file = true;
                }
                savedImages = true;
            }

            if (hasMissingPatch) {
                const putRes = await commanderFetch(
                    `/api/commander/members/${encodeURIComponent(targetMemberId)}`,
                    {
                        method: 'PUT',
                        body: JSON.stringify(missingPatch),
                    },
                );
                const putJson = await putRes.json().catch(() => null);
                if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || idUploadReqIdRef.current !== reqId) return;
                if (putRes.ok && putJson?.success) {
                    const updatedMember = apiData(putJson).member;
                    if (isPlainObject(updatedMember)) {
                        for (const [k, v] of Object.entries(updatedMember)) {
                            if (v !== undefined) merged[k] = v;
                        }
                    } else {
                        merged = { ...merged, ...missingPatch };
                    }
                    if (missingPatch.photo_url && !merged.effective_photo_url) {
                        merged.effective_photo_url = merged.photo_url || missingPatch.photo_url;
                    }
                    savedDetails = true;
                } else {
                    const putErr = extractError(putJson, `Failed To Update Member Details (${putRes.status})`);
                    if (!savedImages) {
                        setIdImagesError(putErr);
                        return;
                    }
                    detailsWarning = putErr;
                }
            }

            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || idUploadReqIdRef.current !== reqId) return;
            setFullMember(merged);
            if (onUpdate) onUpdate(merged);
            if (detailsWarning) {
                setIdImagesError(`Club ID Images Saved, But Missing Details Could Not Be Updated (${detailsWarning}).`);
            } else if (savedImages && savedDetails) {
                setIdImagesNotice('Club ID Images And Missing ID Details Saved Privately.');
            } else if (savedImages) {
                setIdImagesNotice('Club ID Images Saved Privately.');
            } else if (savedDetails) {
                setIdImagesNotice('Missing ID Details Saved.');
            }
            if (savedImages && showIdImages) {
                setIdImagesReloadKey((k) => k + 1);
            }
        } catch (err) {
            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || idUploadReqIdRef.current !== reqId) return;
            setIdImagesError(err?.message || 'Failed To Save Club ID Images.');
        } finally {
            if (mountedRef.current && prevMemberIdRef.current === targetMemberId && idUploadReqIdRef.current === reqId) {
                setUploadingIdImages(false);
            }
        }
    }, [fullMember, member, onUpdate, showIdImages]);

    if (!member) return null;

    const activeMember = fullMember || member;
    const hasClubIdImages = Boolean(
        activeMember.id_front_storage_path
        || activeMember.id_back_storage_path
        || activeMember.waiver_signature_storage_path
        || activeMember.has_id_front
        || activeMember.has_id_back
        || activeHasWaiver
        || activeMember.id_images_captured_at,
    );
    const canManageIdImages = Boolean(
        hasClubIdImages
        || activeMember.id_number !== undefined
        || activeMember.id_number_masked !== undefined
        || activeMember.has_id_on_file
        || activeMember.date_of_birth !== undefined,
    );
    const isMemberRestricted = isMemberInviteRestricted(activeMember, isExcluded);
    const canSendInvite = canResendInvite !== false;
    const hasInviteEmail = Boolean(sanitizeOptionalText(activeMember.email));
    const hasInvitePhone = Boolean(sanitizeOptionalText(activeMember.phone));
    const showInviteAction = Boolean(!editing && canSendInvite && !activeMember.user_id && !isMemberRestricted);
    const showInviteSection = Boolean(!editing && canSendInvite && !isMemberRestricted && (!activeMember.user_id || inviteNotice));

    const handleResendInvite = async () => {
        if (
            resendingInviteRef.current
            || resendingInvite
            || !activeMember?.id
            || !hasInviteEmail
            || !canSendInvite
            || isMemberRestricted
        ) return;
        resendingInviteRef.current = true;
        const reqId = ++resendReqIdRef.current;
        const targetMemberId = activeMember.id;
        setResendingInvite(true);
        setInviteNotice(null);

        try {
            const res = await commanderFetch(
                '/api/commander/members/' + encodeURIComponent(targetMemberId) + '/resend-invite',
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ send_sms: Boolean(includeSmsInvite && sanitizeOptionalText(activeMember.phone)) }),
                },
            );
            const json = res ? await res.json().catch(() => null) : null;
            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || resendReqIdRef.current !== reqId) return;

            const outcome = resolveResendInviteOutcome(Boolean(res?.ok), json);
            if (outcome.linkedMember) {
                const latestBase = activeMemberRef.current && activeMemberRef.current.id === targetMemberId
                    ? activeMemberRef.current
                    : activeMember;
                const merged = mergeMemberPatch(latestBase, outcome.linkedMember);
                setFullMember(merged);
                onUpdate?.(merged);
            }
            setInviteNotice(outcome.notice);
        } catch (err) {
            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || resendReqIdRef.current !== reqId) return;
            setInviteNotice({
                tone: 'err',
                text: err?.message || INVITE_ERROR_FALLBACK,
            });
        } finally {
            if (mountedRef.current && prevMemberIdRef.current === targetMemberId && resendReqIdRef.current === reqId) {
                resendingInviteRef.current = false;
                setResendingInvite(false);
            }
        }
    };

    const handleToggleCr80Photo = (event) => {
        const next = Boolean(event?.target?.checked);
        setIncludeCr80Photo(next);
        writeCr80PhotoPref(next);
    };

    const handlePrintCard = async () => {
        if (typeof onPrintCard !== 'function') return;
        setPrintCardError('');
        const targetMemberId = activeMember?.id;
        const reqId = ++printCardReqIdRef.current;
        try {
            const result = await onPrintCard(activeMember, { includePhoto: includeCr80Photo });
            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || printCardReqIdRef.current !== reqId) return;
            if (isPlainObject(result) && result.printed === false) {
                setPrintCardError(extractError(result, PRINT_CARD_ERROR_FALLBACK));
            }
        } catch (err) {
            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || printCardReqIdRef.current !== reqId) return;
            setPrintCardError(err?.message || PRINT_CARD_ERROR_FALLBACK);
        }
    };

    const startEdit = () => {
        clearIdImageViewer();
        setShowRescanConfirm(false);
        setInviteNotice(null);
        setPrintCardError('');
        setEditForm(buildEditForm(activeMember));
        setEditing(true);
    };

    const managerPinRequired = requiresManagerPinForEdit(activeMember, editForm);

    // Trigger save flow - show PIN modal
    const requestSave = () => {
        setPinValue('');
        setPinError('');
        setShowPinModal(true);
        setTimeout(() => pinInputRef.current?.focus(), 100);
    };

    // Verify PIN and save
    const verifyPinAndSave = async () => {
        if (pinLoading) return;
        if (!isValidStaffPin(pinValue)) {
            setPinError(PIN_REQUIRED_MESSAGE);
            return;
        }
        const targetMemberId = activeMember.id;
        const reqId = ++pinSaveReqIdRef.current;
        setPinLoading(true);
        setSaving(true);
        setPinError('');

        try {
            const venueId = activeMember.venue_id || getVenueId();

            const pinRes = await commanderFetch('/api/commander/staff/verify-pin', {
                method: 'POST',
                body: JSON.stringify({ venue_id: venueId, pin_code: pinValue, purpose: 'override' }),
            });
            const pinJson = await pinRes.json().catch(() => null);
            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || pinSaveReqIdRef.current !== reqId) return;

            const pinCheck = classifyMemberPinResponse(pinRes.status, pinJson);
            if (!pinCheck.ok) {
                if (!pinCheck.preservePin) setPinValue('');
                setPinError(pinCheck.error);
                return;
            }

            const pinData = pinCheck.pinData;

            // Enforce MANAGER_ROLES for tier/status/balance changes and CASHIER_VIEW_ROLES for standard desk edits
            const staffRole = String(pinData.staff?.role || '').toLowerCase();
            const allowedRoles = managerPinRequired ? MANAGER_ROLES : CASHIER_VIEW_ROLES;
            if (!allowedRoles.includes(staffRole)) {
                setPinValue('');
                setPinError(
                    managerPinRequired
                        ? 'Insufficient Permissions - Manager Role Required For Restricted Changes'
                        : 'Insufficient Permissions - Authorized Desk Role Required',
                );
                return;
            }

            const editorName = pinData.staff?.display_name || 'Staff';
            const editorStaffId = pinData.staff?.id;

            // Build sanitized update payload (Postgres DATE columns reject empty strings)
            const dobValue = sanitizeDateField(editForm.date_of_birth);
            const idExpiryValue = sanitizeDateField(editForm.id_expiry);
            const idNumberValue = sanitizeOptionalText(editForm.id_number);

            const payload = {
                first_name: (editForm.first_name || '').trim(),
                last_name: (editForm.last_name || '').trim(),
                email: sanitizeOptionalText(editForm.email),
                phone: sanitizeOptionalText(editForm.phone),
                id_type: editForm.id_type || 'drivers_license',
                id_state: sanitizeOptionalText(editForm.id_state),
                membership_tier: editForm.membership_tier || 'daily',
                membership_status: editForm.membership_status || 'active',
                notes: sanitizeOptionalText(editForm.notes),
                address: {
                    street: (editForm.address_street || '').trim(),
                    city: (editForm.address_city || '').trim(),
                    state: editForm.address_state || '',
                    zip: (editForm.address_zip || '').trim(),
                },
                last_edited_by: editorName,
                last_edited_by_staff_id: editorStaffId,
                last_edited_at: new Date().toISOString(),
                override_staff_session: pinData.staff?.sig ? pinData.staff : undefined,
            };

            // Only include DOB / ID fields when loaded or explicitly entered so an
            // unhydrated list row or cashier terminal can never accidentally wipe stored PII.
            if (dobValue !== null || detailLoaded || activeMember.date_of_birth !== undefined) {
                payload.date_of_birth = dobValue;
            }
            if (idExpiryValue !== null || detailLoaded || activeMember.id_expiry !== undefined) {
                payload.id_expiry = idExpiryValue;
            }
            if (idNumberValue !== null || (canViewIdImages && activeMember.id_number !== undefined)) {
                payload.id_number = idNumberValue;
            }

            const putHeaders = { 'Content-Type': 'application/json' };
            if (pinData.staff?.sig) {
                putHeaders['x-staff-override'] = JSON.stringify(pinData.staff);
            }

            const res = await commanderFetch(`/api/commander/members/${encodeURIComponent(targetMemberId)}`, {
                method: 'PUT',
                headers: putHeaders,
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => null);
            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || pinSaveReqIdRef.current !== reqId) return;

            if (!res.ok || !data?.success) {
                setPinError(extractError(data, `Failed To Update Member (${res.status})`));
                return;
            }

            const updated = apiData(data).member;
            if (updated) {
                setFullMember(updated);
                if (onUpdate) onUpdate(updated);
            }
            setPinValue('');
            setEditing(false);
            setShowPinModal(false);
        } catch (err) {
            if (!mountedRef.current || prevMemberIdRef.current !== targetMemberId || pinSaveReqIdRef.current !== reqId) return;
            console.warn('Update error:', err);
            setPinError(err?.message || 'Unable To Save Changes. Please Try Again.');
        } finally {
            if (mountedRef.current && prevMemberIdRef.current === targetMemberId && pinSaveReqIdRef.current === reqId) {
                setPinLoading(false);
                setSaving(false);
            }
        }
    };
    verifyPinAndSaveRef.current = verifyPinAndSave;

    const handlePinDigitPress = (digit) => {
        if (pinLoading) return;
        setPinValue((prev) => sanitizePinDigits(`${prev}${digit}`));
        setPinError('');
    };

    const handlePinBackspace = () => {
        if (pinLoading) return;
        setPinValue((prev) => prev.slice(0, -1));
        setPinError('');
    };

    const handlePinClear = () => {
        if (pinLoading) return;
        setPinValue('');
        setPinError('');
    };

    const handleIdViewPinDigitPress = (digit) => {
        if (idViewPinLoading) return;
        setIdViewPin((prev) => sanitizePinDigits(`${prev}${digit}`));
        setIdViewPinError('');
    };

    const handleIdViewPinBackspace = () => {
        if (idViewPinLoading) return;
        setIdViewPin((prev) => prev.slice(0, -1));
        setIdViewPinError('');
    };

    const handleIdViewPinClear = () => {
        if (idViewPinLoading) return;
        setIdViewPin('');
        setIdViewPinError('');
    };

    const formatTime = (minutes) => {
        if (!minutes && minutes !== 0) return '--';
        const h = Math.floor(minutes / 60);
        const m = minutes % 60;
        return h > 0 ? `${h}h ${m}m` : `${m}m`;
    };

    const formatCurrency = (amount) => {
        if (!amount && amount !== 0) return '$0.00';
        return `$${Number(amount).toFixed(2)}`;
    };

    const addr = activeMember.address || {};
    const fullAddress = [addr.street, addr.city, addr.state, addr.zip].filter(Boolean).join(', ');
    const avatarUrl = activeMember.effective_photo_url
        || activeMember.linked_profile?.avatar_url
        || activeMember.photo_url
        || null;
    const idSummary = formatMemberIdSummary(activeMember, canViewIdImages);
    const waiverSignedDate = formatShortDate(activeMember.waiver_signed_at);
    const waiverSignerName = sanitizeOptionalText(activeMember.waiver_signed_by)
        || sanitizeOptionalText(activeMember.waiver_signer_name);

    const inputClass = "w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none";
    const selectClass = inputClass;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="absolute inset-0 bg-black/60" onClick={handlePanelClose} />
            <div className="relative bg-[#0A1829] rounded-xl w-full max-w-lg max-h-[90vh] overflow-y-auto border border-[#445E77] shadow-2xl">
                {/* Header */}
                <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] p-4 flex items-center justify-between z-10">
                    <h2 className="text-lg font-bold text-[#F2F7FF]">Member Profile</h2>
                    <div className="flex items-center gap-2">
                        {!editing && <button onClick={startEdit} className="flex items-center gap-1.5 px-3 py-1.5 bg-[#132A42] hover:bg-[#1B3753] rounded-lg text-sm text-[#BDD0E2] transition-colors"><Edit2 className="w-3.5 h-3.5" /> Edit</button>}
                        <button onClick={handlePanelClose} className="p-2 hover:bg-[#132A42] rounded-lg"><X className="w-5 h-5 text-[#BDD0E2]" /></button>
                    </div>
                </div>

                <div className="p-4 space-y-4">
                    {/* Profile Header */}
                    <div className="text-center">
                        <div className="w-20 h-20 bg-[#132A42] rounded-full flex items-center justify-center mx-auto mb-3 overflow-hidden">
                            {avatarUrl ? <img src={avatarUrl} alt="" className="w-20 h-20 rounded-full object-cover" /> : <User className="w-10 h-10 text-[#BDD0E2]" />}
                        </div>
                        <h3 className="text-xl font-bold text-[#F2F7FF]">{activeMember.first_name} {activeMember.last_name}</h3>
                        <p className="text-sm font-mono text-[#F2F7FF]">{activeMember.member_number}</p>
                        <div className="flex items-center justify-center gap-2 mt-2">
                            <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: (TIER_COLORS[activeMember.membership_tier] || '#BDD0E2') + '20', color: legibleText(TIER_COLORS[activeMember.membership_tier] || '#BDD0E2') }}>{(TIER_LABELS[activeMember.membership_tier] || activeMember.membership_tier || '-').toUpperCase()}</span>
                            <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: (STATUS_COLORS[activeMember.membership_status] || '#9FB3C8') + '20', color: legibleText(STATUS_COLORS[activeMember.membership_status] || '#9FB3C8') }}>{activeMember.membership_status?.toUpperCase()}</span>
                        </div>
                    </div>

                    {/* Stats */}
                    <div className="grid grid-cols-3 gap-2">
                        <div className="bg-[#040D18] rounded-lg p-3 text-center">
                            <div className="text-lg font-bold text-[#F2F7FF]">{activeMember.total_visits || 0}</div>
                            <div className="text-xs text-[#9FB3C8]">Visits</div>
                        </div>
                        <div className="bg-[#040D18] rounded-lg p-3 text-center">
                            <div className="text-lg font-bold text-[#F2F7FF]">{Number(activeMember.total_hours_played || 0).toFixed(0)}h</div>
                            <div className="text-xs text-[#9FB3C8]">Hours</div>
                        </div>
                        <div className="bg-[#040D18] rounded-lg p-3 text-center">
                            <div className="text-lg font-bold text-[#F2F7FF]">{activeMember.last_visit ? new Date(activeMember.last_visit).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '--'}</div>
                            <div className="text-xs text-[#9FB3C8]">Last Visit</div>
                        </div>
                    </div>

                    {/* Edit Mode */}
                    {editing ? (
                        <div className="space-y-4">
                            {/* Personal Info Section */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Personal Information</h4>
                                <div className="grid grid-cols-2 gap-3">
                                    <Field label="First Name">
                                        <input type="text" value={editForm.first_name} onChange={e => setEditForm(p => ({ ...p, first_name: e.target.value }))} className={inputClass} />
                                    </Field>
                                    <Field label="Last Name">
                                        <input type="text" value={editForm.last_name} onChange={e => setEditForm(p => ({ ...p, last_name: e.target.value }))} className={inputClass} />
                                    </Field>
                                </div>
                                <Field label="Date Of Birth">
                                    <input type="date" value={editForm.date_of_birth} onChange={e => setEditForm(p => ({ ...p, date_of_birth: e.target.value }))} className={inputClass} />
                                </Field>
                            </div>

                            {/* Contact Section */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Contact</h4>
                                <Field label="Email">
                                    <input type="email" value={editForm.email} onChange={e => setEditForm(p => ({ ...p, email: e.target.value }))} className={inputClass} placeholder="email@example.com" />
                                </Field>
                                <Field label="Phone">
                                    <input type="tel" value={editForm.phone} onChange={e => setEditForm(p => ({ ...p, phone: e.target.value }))} className={inputClass} placeholder="(555) 555-5555" />
                                </Field>
                            </div>

                            {/* Address Section */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Address</h4>
                                <Field label="Street">
                                    <input type="text" value={editForm.address_street} onChange={e => setEditForm(p => ({ ...p, address_street: e.target.value }))} className={inputClass} placeholder="123 Main St" />
                                </Field>
                                <div className="grid grid-cols-6 gap-3">
                                    <div className="col-span-3">
                                        <Field label="City">
                                            <input type="text" value={editForm.address_city} onChange={e => setEditForm(p => ({ ...p, address_city: e.target.value }))} className={inputClass} />
                                        </Field>
                                    </div>
                                    <div className="col-span-1">
                                        <Field label="State">
                                            <select value={editForm.address_state} onChange={e => setEditForm(p => ({ ...p, address_state: e.target.value }))} className={selectClass}>
                                                <option value="">--</option>
                                                {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                                            </select>
                                        </Field>
                                    </div>
                                    <div className="col-span-2">
                                        <Field label="ZIP">
                                            <input type="text" value={editForm.address_zip} onChange={e => setEditForm(p => ({ ...p, address_zip: e.target.value }))} className={inputClass} placeholder="75001" />
                                        </Field>
                                    </div>
                                </div>
                            </div>

                            {/* ID Section */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">ID Information</h4>
                                <div className="grid grid-cols-2 gap-3">
                                    <Field label="ID Type">
                                        <select value={editForm.id_type} onChange={e => setEditForm(p => ({ ...p, id_type: e.target.value }))} className={selectClass}>
                                            <option value="drivers_license">Driver's License</option>
                                            <option value="state_id">State ID</option>
                                            <option value="passport">Passport</option>
                                            <option value="id_card">Passport Card / Travel ID</option>
                                            <option value="military_id">Military ID</option>
                                            <option value="tribal_id">Tribal ID</option>
                                            <option value="temporary_paper_id">Temporary Paper ID (30-Day)</option>
                                            <option value="other">Other</option>
                                        </select>
                                    </Field>
                                    <Field label="ID Number">
                                        {!canViewIdImages && (
                                            Boolean(activeMember.id_number_masked) ||
                                            (activeMember.id_number_masked === undefined && Boolean(activeMember.has_id_on_file))
                                        ) ? (
                                            <div
                                                data-testid="member-detail-id-number-masked-readonly"
                                                className="w-full px-3 py-2 bg-[#0A1829] border border-[#445E77] rounded-lg text-[#9FB3C8] text-sm select-none"
                                            >
                                                {activeMember.id_number_masked || 'On File'} (Supervisor Only)
                                            </div>
                                        ) : (
                                            <input type="text" value={editForm.id_number} onChange={e => setEditForm(p => ({ ...p, id_number: e.target.value }))} className={inputClass} />
                                        )}
                                    </Field>
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                    <Field label="Issuing State">
                                        <select value={editForm.id_state} onChange={e => setEditForm(p => ({ ...p, id_state: e.target.value }))} className={selectClass}>
                                            <option value="">--</option>
                                            {editForm.id_state && !US_STATES.includes(editForm.id_state) && (
                                                <option value={editForm.id_state}>{editForm.id_state}</option>
                                            )}
                                            {US_STATES.map(s => <option key={s} value={s}>{s}</option>)}
                                        </select>
                                    </Field>
                                    <Field label="Expiry">
                                        <input type="date" value={editForm.id_expiry} onChange={e => setEditForm(p => ({ ...p, id_expiry: e.target.value }))} className={inputClass} />
                                    </Field>
                                </div>
                            </div>

                            {/* Membership Section */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Membership</h4>
                                <div className="grid grid-cols-2 gap-3">
                                    <Field label="Tier">
                                        <select value={editForm.membership_tier} onChange={e => setEditForm(p => ({ ...p, membership_tier: e.target.value }))} className={selectClass}>
                                            <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option>
                                        </select>
                                    </Field>
                                    <Field label="Status">
                                        <select value={editForm.membership_status} onChange={e => setEditForm(p => ({ ...p, membership_status: e.target.value }))} className={selectClass}>
                                            <option value="active">Active</option><option value="suspended">Suspended</option><option value="expired">Expired</option><option value="banned">Banned</option>
                                        </select>
                                    </Field>
                                </div>
                            </div>

                            {/* Notes */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Notes</h4>
                                <textarea value={editForm.notes} onChange={e => setEditForm(p => ({ ...p, notes: e.target.value }))} className={inputClass + " resize-none"} rows={3} placeholder="Internal Notes About This Member..." />
                            </div>

                            {/* Save / Cancel */}
                            <div className="flex gap-2">
                                <button onClick={() => setEditing(false)} className="flex-1 py-2.5 bg-[#132A42] text-[#BDD0E2] rounded-lg text-sm font-medium hover:bg-[#1B3753] transition-colors">Cancel</button>
                                <button onClick={requestSave} disabled={saving} className="flex-1 py-2.5 bg-[#0C55C0] text-white rounded-lg text-sm font-medium flex items-center justify-center gap-2 hover:bg-[#0A4AA8] transition-colors">
                                    <Lock className="w-3.5 h-3.5" /> Save With PIN
                                </button>
                            </div>
                        </div>
                    ) : (
                        <>
                            {/* Contact Info */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-2.5 text-sm">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider mb-2">Contact Information</h4>
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><Mail className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">{activeMember.email || 'No Email On File'}</span></div>
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><Phone className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">{activeMember.phone || 'No Phone On File'}</span></div>
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><MapPin className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">{fullAddress || 'No Address On File'}</span></div>
                            </div>

                            {/* Smarter.Poker Account Invite */}
                            {showInviteSection && (
                                <div
                                    data-testid="member-detail-invite-section"
                                    className="bg-[#040D18] rounded-xl p-4 space-y-2.5 border border-[#445E77]/60"
                                >
                                    <div className="flex items-center gap-2">
                                        <Send className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                        <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Smarter.Poker Account Invite</h4>
                                    </div>

                                    {showInviteAction && (
                                        hasInviteEmail ? (
                                            <div className="space-y-2.5">
                                                {hasInvitePhone && (
                                                    <label className="flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer select-none">
                                                        <input
                                                            type="checkbox"
                                                            data-testid="member-detail-resend-sms-toggle"
                                                            checked={includeSmsInvite}
                                                            onChange={(e) => setIncludeSmsInvite(e.target.checked)}
                                                            className="h-4 w-4 rounded border-[#5A7590] bg-[#132A42] accent-[#0C55C0] focus:outline-none"
                                                        />
                                                        <span>Also Text Link To Phone</span>
                                                    </label>
                                                )}

                                                <button
                                                    type="button"
                                                    data-testid="member-detail-resend-invite-button"
                                                    disabled={resendingInvite}
                                                    onClick={handleResendInvite}
                                                    className="w-full py-2 px-3 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
                                                >
                                                    {resendingInvite
                                                        ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                        : <Send className="w-3.5 h-3.5" />}
                                                    {resendingInvite ? 'Sending Invite...' : 'Resend Smarter.Poker Invite'}
                                                </button>
                                            </div>
                                        ) : (
                                            <p className="text-xs text-[#9FB3C8]">
                                                Add An Email Address To Send A Smarter.Poker Invite
                                            </p>
                                        )
                                    )}

                                    {inviteNotice && (
                                        <div
                                            role={inviteNotice.tone === 'err' ? 'alert' : 'status'}
                                            data-testid="member-detail-invite-notice"
                                            className={`p-2.5 rounded-lg text-xs flex items-start gap-2 border ${
                                                inviteNotice.tone === 'err'
                                                    ? 'bg-[#EF4444]/10 border-[#EF4444]/30 text-[#EF4444]'
                                                    : inviteNotice.tone === 'warn'
                                                        ? 'bg-[#1054AE]/10 border-[#1054AE]/40 text-[#BDD0E2]'
                                                        : 'bg-[#0C55C0]/10 border-[#1054AE]/40 text-[#F2F7FF]'
                                            }`}
                                        >
                                            {inviteNotice.tone === 'ok'
                                                ? <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                                                : <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />}
                                            <span>{inviteNotice.text}</span>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Personal Info */}
                            <div className="bg-[#040D18] rounded-xl p-4 space-y-2.5 text-sm">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider mb-2">Personal Details</h4>
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><Calendar className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">{formatDateOfBirth(activeMember.date_of_birth)}</span></div>
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><CreditCard className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">{idSummary}</span></div>
                                {activeMember.notes && <div className="flex items-start gap-3 text-[#BDD0E2]"><FileText className="w-4 h-4 flex-shrink-0 mt-0.5" /><span className="text-[#F2F7FF]">{activeMember.notes}</span></div>}
                                <div className="flex items-center gap-3 text-[#BDD0E2]"><Clock className="w-4 h-4 flex-shrink-0" /><span className="text-[#F2F7FF]">Joined {activeMember.created_at ? new Date(activeMember.created_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '--'}</span></div>
                                {activeMember.waiver_signed_at && (
                                    <div
                                        data-testid="member-detail-waiver-badge"
                                        className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#0C55C0]/15 border border-[#1054AE]/40 text-xs text-[#F2F7FF]"
                                    >
                                        <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                        <span>
                                            Club Rules &amp; Waiver Signed{waiverSignedDate ? ` ${waiverSignedDate}` : ''}
                                            {waiverSignerName ? ` (${waiverSignerName})` : ''}
                                        </span>
                                    </div>
                                )}
                            </div>

                            {/* Private Club ID Images */}
                            {canManageIdImages && (
                                <div className="bg-[#040D18] rounded-xl p-4 space-y-3 border border-[#445E77]/60">
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="flex items-center gap-2">
                                            <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                            <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider">Club ID Images</h4>
                                        </div>
                                        {activeMember.id_images_captured_at && (
                                            <span className="text-[11px] text-[#9FB3C8]">
                                                Captured {new Date(activeMember.id_images_captured_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                                            </span>
                                        )}
                                    </div>

                                    {hasClubIdImages && !canViewIdImages ? (
                                        <p
                                            data-testid="member-detail-id-restricted-notice"
                                            className="text-xs text-[#9FB3C8]"
                                        >
                                            Stored Privately (Owner &amp; Supervisor Access Only)
                                        </p>
                                    ) : (
                                        <p className="text-xs text-[#9FB3C8]">
                                            Stored Privately In Your Club's Smarter.Poker Database Only - Never Saved To This Device.
                                        </p>
                                    )}

                                    <div className="flex flex-wrap gap-2">
                                        {hasClubIdImages && canViewIdImages && (
                                            <button
                                                type="button"
                                                data-testid="member-detail-view-id-button"
                                                disabled={loadingIdImages || uploadingIdImages}
                                                onClick={() => {
                                                    setIdImagesError('');
                                                    setShowRescanConfirm(false);
                                                    if (showIdImages) {
                                                        clearIdImageViewer();
                                                    } else {
                                                        setIdViewPin('');
                                                        setIdViewPinError('');
                                                        setShowIdViewPin((v) => !v);
                                                        setTimeout(() => idViewPinInputRef.current?.focus(), 60);
                                                    }
                                                }}
                                                className="flex-1 py-2 px-3 bg-[#132A42] hover:bg-[#1B3753] border border-[#445E77] text-[#F2F7FF] rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
                                            >
                                                {showIdImages ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                                                {showIdImages ? 'Hide ID Images' : 'View ID Images'}
                                            </button>
                                        )}
                                        {canCaptureIdImages && (
                                            <button
                                                type="button"
                                                data-testid="member-detail-rescan-id-button"
                                                disabled={uploadingIdImages}
                                                onClick={handleRequestIdCapture}
                                                className="flex-1 py-2 px-3 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60"
                                            >
                                                {uploadingIdImages
                                                    ? <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                    : <ScanLine className="w-3.5 h-3.5" />}
                                                {uploadingIdImages ? 'Saving ID Images...' : 'Scan / Update ID'}
                                            </button>
                                        )}
                                    </div>

                                    {showRescanConfirm && (
                                        <div
                                            data-testid="member-detail-rescan-confirm"
                                            className="p-3 bg-[#0A1829] border border-[#445E77] rounded-lg space-y-2.5"
                                        >
                                            <div className="flex items-center gap-2 text-xs font-medium text-[#F2F7FF]">
                                                <AlertTriangle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                                <span>Replace Existing Stored ID Images?</span>
                                            </div>
                                            <div className="flex gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => setShowRescanConfirm(false)}
                                                    className="flex-1 py-1.5 px-3 bg-[#132A42] hover:bg-[#1B3753] text-[#BDD0E2] rounded-lg text-xs font-medium transition-colors"
                                                >
                                                    Cancel
                                                </button>
                                                <button
                                                    type="button"
                                                    data-testid="member-detail-rescan-confirm-button"
                                                    onClick={handleOpenIdCapture}
                                                    className="flex-1 py-1.5 px-3 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg text-xs font-medium transition-colors"
                                                >
                                                    Confirm Replace
                                                </button>
                                            </div>
                                        </div>
                                    )}

                                    {canViewIdImages && showIdViewPin && !showIdImages && (
                                        <div
                                            data-testid="member-detail-id-view-pin-prompt"
                                            className="p-3 bg-[#0A1829] border border-[#445E77] rounded-lg space-y-2.5"
                                        >
                                            <div className="flex items-center gap-2 text-xs font-medium text-[#F2F7FF]">
                                                <Lock className="w-3.5 h-3.5 text-[#F2F7FF] flex-shrink-0" />
                                                <span>Enter Owner / Supervisor PIN To View ID</span>
                                            </div>
                                            <div
                                                data-testid="member-detail-id-view-pin-dots"
                                                className="flex items-center justify-center gap-2.5"
                                                aria-label={`${idViewPin.length} Of 4 PIN Digits Entered`}
                                            >
                                                {[0, 1, 2, 3].map((idx) => (
                                                    <div
                                                        key={idx}
                                                        data-testid={`member-detail-id-view-pin-dot-${idx}`}
                                                        data-filled={idx < idViewPin.length ? 'true' : 'false'}
                                                        className={`w-3.5 h-3.5 rounded-full border-2 transition-colors ${
                                                            idx < idViewPin.length
                                                                ? 'bg-[#1054AE] border-[#3C82E0]'
                                                                : 'bg-[#040D18] border-[#5A7590]'
                                                        }`}
                                                    />
                                                ))}
                                            </div>
                                            <input
                                                ref={idViewPinInputRef}
                                                type="password"
                                                inputMode="numeric"
                                                pattern="[0-9]*"
                                                autoComplete="off"
                                                maxLength={4}
                                                data-testid="member-detail-id-view-pin-input"
                                                value={idViewPin}
                                                onChange={(e) => {
                                                    setIdViewPin(sanitizePinDigits(e.target.value));
                                                    setIdViewPinError('');
                                                }}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter') handleAuthorizeIdView();
                                                }}
                                                placeholder="4-Digit PIN"
                                                className="w-full px-3 py-2 bg-[#040D18] border border-[#5A7590] rounded-lg text-center text-base font-mono text-[#F2F7FF] tracking-[0.35em] focus:border-[#1054AE] focus:outline-none"
                                            />
                                            {idViewPinError && (
                                                <div role="alert" className="flex items-center gap-1.5 text-xs text-[#EF4444]">
                                                    <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" />
                                                    <span>{idViewPinError}</span>
                                                </div>
                                            )}
                                            {/* Touch-Friendly 0-9 Numeric Keypad */}
                                            <div data-testid="member-detail-id-view-pin-keypad" className="grid grid-cols-3 gap-1.5">
                                                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => (
                                                    <button
                                                        key={digit}
                                                        type="button"
                                                        data-testid={`member-detail-id-view-pin-key-${digit}`}
                                                        disabled={idViewPinLoading}
                                                        onClick={() => handleIdViewPinDigitPress(String(digit))}
                                                        className="min-h-[42px] py-2 rounded-lg bg-[#132A42] hover:bg-[#1B3753] active:bg-[#1054AE] border border-[#445E77] text-[#F2F7FF] text-base font-bold transition-colors select-none disabled:opacity-50"
                                                    >
                                                        {digit}
                                                    </button>
                                                ))}
                                                <button
                                                    type="button"
                                                    data-testid="member-detail-id-view-pin-clear"
                                                    disabled={idViewPinLoading || idViewPin.length === 0}
                                                    onClick={handleIdViewPinClear}
                                                    className="min-h-[42px] py-2 rounded-lg bg-[#132A42] hover:bg-[#1B3753] active:bg-[#040D18] border border-[#445E77] text-[#BDD0E2] text-xs font-bold transition-colors select-none disabled:opacity-40"
                                                >
                                                    Clear
                                                </button>
                                                <button
                                                    type="button"
                                                    data-testid="member-detail-id-view-pin-key-0"
                                                    disabled={idViewPinLoading}
                                                    onClick={() => handleIdViewPinDigitPress('0')}
                                                    className="min-h-[42px] py-2 rounded-lg bg-[#132A42] hover:bg-[#1B3753] active:bg-[#1054AE] border border-[#445E77] text-[#F2F7FF] text-base font-bold transition-colors select-none disabled:opacity-50"
                                                >
                                                    0
                                                </button>
                                                <button
                                                    type="button"
                                                    data-testid="member-detail-id-view-pin-backspace"
                                                    aria-label="Delete Digit"
                                                    disabled={idViewPinLoading || idViewPin.length === 0}
                                                    onClick={handleIdViewPinBackspace}
                                                    className="min-h-[42px] py-2 rounded-lg bg-[#132A42] hover:bg-[#1B3753] active:bg-[#040D18] border border-[#445E77] text-[#BDD0E2] flex items-center justify-center transition-colors select-none disabled:opacity-40"
                                                >
                                                    <Delete className="w-4 h-4" />
                                                </button>
                                            </div>
                                            <div className="flex gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setShowIdViewPin(false);
                                                        setIdViewPin('');
                                                        setIdViewPinError('');
                                                    }}
                                                    className="flex-1 py-1.5 px-3 bg-[#132A42] hover:bg-[#1B3753] text-[#BDD0E2] rounded-lg text-xs font-medium transition-colors"
                                                >
                                                    Cancel
                                                </button>
                                                <button
                                                    type="button"
                                                    data-testid="member-detail-id-view-unlock-button"
                                                    disabled={idViewPinLoading || !isValidStaffPin(idViewPin)}
                                                    onClick={handleAuthorizeIdView}
                                                    className="flex-1 py-1.5 px-3 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-60"
                                                >
                                                    {idViewPinLoading ? 'Verifying...' : 'Unlock'}
                                                </button>
                                            </div>
                                        </div>
                                    )}

                                    {idImagesNotice && (
                                        <div className="p-2.5 bg-[#0C55C0]/10 border border-[#1054AE]/40 rounded-lg text-xs text-[#F2F7FF]">
                                            {idImagesNotice}
                                        </div>
                                    )}

                                    {idImagesError && (
                                        <div role="alert" className="p-2.5 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg text-xs text-[#EF4444]">
                                            {idImagesError}
                                        </div>
                                    )}

                                    {canViewIdImages && showIdImages && (
                                        <div className="space-y-3 pt-1">
                                            <div className="flex items-center justify-between text-[11px] text-[#9FB3C8]">
                                                <span data-testid="member-detail-id-autohide-timer">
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
                                                    <canvas ref={frontIdCanvasRef} className="max-h-[42vh] w-auto max-w-full mx-auto block rounded" />
                                                </div>
                                            </div>
                                            <div className={idImageSides.back ? 'space-y-1' : 'hidden'}>
                                                <p className="text-[11px] font-medium text-[#BDD0E2]">Back Of ID</p>
                                                <div className="rounded-lg overflow-hidden bg-black border border-[#445E77] p-1">
                                                    <canvas ref={backIdCanvasRef} className="max-h-[42vh] w-auto max-w-full mx-auto block rounded" />
                                                </div>
                                            </div>
                                            <div className={idImageSides.waiver ? 'space-y-1' : 'hidden'}>
                                                <p className="text-[11px] font-medium text-[#BDD0E2]">Signed Club Waiver</p>
                                                <div className="rounded-lg overflow-hidden bg-black border border-[#445E77] p-1">
                                                    <canvas
                                                        ref={waiverIdCanvasRef}
                                                        data-testid="member-detail-waiver-canvas"
                                                        className="max-h-[42vh] w-auto max-w-full mx-auto block rounded"
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* ── BOTTOM SECTION: Club Status, Time, Comps ── */}
                            <div className="bg-[#040D18] rounded-xl p-4">
                                <h4 className="text-xs font-bold text-[#9FB3C8] uppercase tracking-wider mb-3">Account Status</h4>
                                <div className="grid grid-cols-3 gap-2">
                                    {/* Club Status */}
                                    <button
                                        type="button"
                                        onClick={() => navigateToRoute(`/commander/cashier?action=membership&member_id=${encodeURIComponent(activeMember.id ?? '')}`)}
                                        className="bg-[#0A1829] rounded-lg p-3 text-center border border-[#445E77] hover:bg-[#132A42]/50 transition-colors cursor-pointer block w-full"
                                    >
                                        <div className="w-8 h-8 rounded-full mx-auto mb-2 flex items-center justify-center"
                                            style={{ backgroundColor: (STATUS_COLORS[activeMember.membership_status] || '#9FB3C8') + '20' }}>
                                            <Shield className="w-4 h-4" style={{ color: legibleText(STATUS_COLORS[activeMember.membership_status] || '#9FB3C8') }} />
                                        </div>
                                        <div className="text-sm font-bold capitalize" style={{ color: legibleText(STATUS_COLORS[activeMember.membership_status] || '#9FB3C8') }}>
                                            {activeMember.membership_status || 'Unknown'}
                                        </div>
                                        <div className={`text-[10px] mt-0.5 ${activeMember.membership_expires && new Date(activeMember.membership_expires) < new Date() ? 'text-[#EF4444] font-bold' : 'text-[#9FB3C8]'}`}>
                                            {activeMember.membership_expires ? `Expires ${new Date(activeMember.membership_expires).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : 'Club Status'}
                                        </div>
                                    </button>

                                    {/* Available Time */}
                                    <button
                                        type="button"
                                        onClick={() => navigateToRoute(`/commander/cashier?action=addtime&member_id=${encodeURIComponent(activeMember.id ?? '')}`)}
                                        className="bg-[#0A1829] rounded-lg p-3 text-center border border-[#445E77] hover:bg-[#132A42]/50 transition-colors cursor-pointer block w-full"
                                    >
                                        <div className="w-8 h-8 rounded-full mx-auto mb-2 flex items-center justify-center bg-[#1054AE]/20">
                                            <Clock className="w-4 h-4 text-[#F2F7FF]" />
                                        </div>
                                        <div className="text-sm font-bold text-[#F2F7FF]">
                                            {formatTime(activeMember.time_balance_minutes)}
                                        </div>
                                        <div className="text-[10px] text-[#9FB3C8] mt-0.5">Available Time</div>
                                    </button>

                                    {/* Comps Available */}
                                    <button
                                        type="button"
                                        onClick={() => navigateToRoute(`/commander/comps?member_id=${encodeURIComponent(activeMember.id ?? '')}`)}
                                        className="bg-[#0A1829] rounded-lg p-3 text-center border border-[#445E77] hover:bg-[#132A42]/50 transition-colors cursor-pointer block w-full"
                                    >
                                        <div className="w-8 h-8 rounded-full mx-auto mb-2 flex items-center justify-center bg-[#0C55C0]/20">
                                            <DollarSign className="w-4 h-4 text-[#F2F7FF]" />
                                        </div>
                                        <div className="text-sm font-bold text-[#F2F7FF]">
                                            {formatCurrency(activeMember.comp_balance)}
                                        </div>
                                        <div className="text-[10px] text-[#9FB3C8] mt-0.5">Comps Available</div>
                                    </button>
                                </div>
                            </div>

                            {/* Audit Trail */}
                            {activeMember.last_edited_by && (
                                <div className="text-xs text-[#9FB3C8] text-center px-4">
                                    Last Edited By <span className="text-[#BDD0E2] font-medium">{activeMember.last_edited_by}</span>
                                    {activeMember.last_edited_at && <> On {new Date(activeMember.last_edited_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} At {new Date(activeMember.last_edited_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</>}
                                </div>
                            )}

                            {/* Card Preview */}
                            {showCard ? (
                                <div className="flex flex-col items-center">
                                    <MemberCard member={activeMember} venueName={venueName} includePhoto={includeCr80Photo} printFormat={printFormat} cardTheme={cardTheme} onPrint={onPrintCard ? handlePrintCard : undefined} />
                                    {printCardError && (
                                        <div
                                            role="alert"
                                            data-testid="member-detail-print-error"
                                            className="mt-2.5 w-full max-w-[340px] p-2.5 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg text-xs text-[#EF4444] flex items-start gap-2"
                                        >
                                            <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                                            <span>{printCardError}</span>
                                        </div>
                                    )}
                                    <label className="mt-2.5 flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            data-testid="member-detail-cr80-photo-toggle"
                                            checked={includeCr80Photo}
                                            onChange={handleToggleCr80Photo}
                                            className="h-4 w-4 rounded border-[#5A7590] bg-[#132A42] accent-[#0C55C0] focus:outline-none"
                                        />
                                        <span>Include Member Photo On CR80 Card</span>
                                    </label>
                                    <button onClick={() => { setPrintCardError(''); setShowCard(false); }} className="mt-2 text-sm text-[#BDD0E2]">Hide Card</button>
                                </div>
                            ) : (
                                <button onClick={() => { setPrintCardError(''); setShowCard(true); }} className="w-full py-2.5 bg-[#132A42] text-[#F2F7FF] rounded-lg text-sm font-medium flex items-center justify-center gap-2 hover:bg-[#1B3753] transition-colors">
                                    <Printer className="w-4 h-4" /> Show / Print Card
                                </button>
                            )}

                            {typeof onReplaceLostCard === 'function' && (
                                <button
                                    type="button"
                                    data-testid="member-detail-replace-lost-card-button"
                                    onClick={() => onReplaceLostCard(activeMember)}
                                    className="w-full py-2.5 bg-[#EF4444]/10 hover:bg-[#EF4444]/20 border border-[#EF4444]/30 text-[#EF4444] rounded-lg text-sm font-medium flex items-center justify-center gap-2 transition-colors"
                                >
                                    <AlertTriangle className="w-4 h-4" /> Lost / Stolen Card
                                </button>
                            )}
                        </>
                    )}
                </div>
            </div>

            {/* PIN Verification Modal */}
            {showPinModal && (
                <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-black/70" onClick={() => { if (!pinLoading) setShowPinModal(false); }} />
                    <div
                        data-testid="member-detail-pin-modal"
                        className="relative bg-[#0A1829] rounded-xl w-full max-w-xs p-5 border border-[#445E77] shadow-2xl text-center"
                    >
                        <div className="w-12 h-12 bg-[#0C55C0]/20 rounded-full flex items-center justify-center mx-auto mb-3">
                            <Lock className="w-6 h-6 text-[#F2F7FF]" />
                        </div>
                        <h3 className="text-lg font-bold text-[#F2F7FF] mb-1">
                            {managerPinRequired ? 'Manager PIN Required' : 'Verify Staff PIN'}
                        </h3>
                        <p className="text-xs text-[#9FB3C8] mb-3">
                            {managerPinRequired
                                ? 'Manager Or Owner PIN Required For Restricted Changes'
                                : 'Authorized Desk Staff PIN Required To Save Changes'}
                        </p>

                        {/* 4-Digit PIN Progress Dots */}
                        <div
                            data-testid="member-detail-pin-dots"
                            className="flex items-center justify-center gap-3 mb-3"
                            aria-label={`${pinValue.length} Of 4 PIN Digits Entered`}
                        >
                            {[0, 1, 2, 3].map((idx) => (
                                <div
                                    key={idx}
                                    data-testid={`member-detail-pin-dot-${idx}`}
                                    data-filled={idx < pinValue.length ? 'true' : 'false'}
                                    className={`w-4 h-4 rounded-full border-2 transition-colors ${
                                        idx < pinValue.length
                                            ? 'bg-[#1054AE] border-[#3C82E0]'
                                            : 'bg-[#040D18] border-[#5A7590]'
                                    }`}
                                />
                            ))}
                        </div>

                        {/* Hardware Keyboard Input (Synced With Touch Keypad) */}
                        <input
                            ref={pinInputRef}
                            type="password"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            autoComplete="off"
                            maxLength={4}
                            data-testid="member-detail-pin-input"
                            value={pinValue}
                            onChange={(e) => { setPinValue(sanitizePinDigits(e.target.value)); setPinError(''); }}
                            onKeyDown={(e) => { if (e.key === 'Enter') verifyPinAndSave(); }}
                            placeholder="4-Digit PIN"
                            className="w-full px-3 py-2 bg-[#040D18] border border-[#445E77] rounded-lg text-center text-lg font-mono text-[#F2F7FF] tracking-[0.5em] focus:border-[#1054AE] focus:outline-none mb-3"
                        />

                        {pinError && (
                            <div role="alert" data-testid="member-detail-pin-error" className="flex items-center justify-center gap-1.5 text-xs text-[#EF4444] mb-3">
                                <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0" /> <span>{pinError}</span>
                            </div>
                        )}

                        {/* Touch-Friendly 0-9 Numeric Keypad */}
                        <div data-testid="member-detail-pin-keypad" {...PIN_PAD_KEYS} className="grid grid-cols-3 gap-2 mb-3">
                            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => (
                                <button
                                    key={digit}
                                    type="button"
                                    data-testid={`member-detail-pin-key-${digit}`}
                                    disabled={pinLoading}
                                    onClick={() => handlePinDigitPress(String(digit))}
                                    className="min-h-[48px] py-2.5 rounded-xl bg-[#132A42] hover:bg-[#1B3753] active:bg-[#1054AE] border border-[#445E77] text-[#F2F7FF] text-lg font-bold transition-colors select-none disabled:opacity-50"
                                >
                                    {digit}
                                </button>
                            ))}
                            <button
                                type="button"
                                data-testid="member-detail-pin-clear"
                                disabled={pinLoading || pinValue.length === 0}
                                onClick={handlePinClear}
                                className="min-h-[48px] py-2.5 rounded-xl bg-[#132A42] hover:bg-[#1B3753] active:bg-[#040D18] border border-[#445E77] text-[#BDD0E2] text-xs font-bold transition-colors select-none disabled:opacity-40"
                            >
                                Clear
                            </button>
                            <button
                                type="button"
                                data-testid="member-detail-pin-key-0"
                                disabled={pinLoading}
                                onClick={() => handlePinDigitPress('0')}
                                className="min-h-[48px] py-2.5 rounded-xl bg-[#132A42] hover:bg-[#1B3753] active:bg-[#1054AE] border border-[#445E77] text-[#F2F7FF] text-lg font-bold transition-colors select-none disabled:opacity-50"
                            >
                                0
                            </button>
                            <button
                                type="button"
                                data-testid="member-detail-pin-backspace"
                                aria-label="Delete Digit"
                                disabled={pinLoading || pinValue.length === 0}
                                onClick={handlePinBackspace}
                                className="min-h-[48px] py-2.5 rounded-xl bg-[#132A42] hover:bg-[#1B3753] active:bg-[#040D18] border border-[#445E77] text-[#BDD0E2] flex items-center justify-center transition-colors select-none disabled:opacity-40"
                            >
                                <Delete className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="flex gap-2">
                            <button
                                type="button"
                                data-testid="member-detail-pin-cancel"
                                disabled={pinLoading}
                                onClick={() => { setShowPinModal(false); setPinValue(''); setPinError(''); }}
                                className="flex-1 py-2.5 bg-[#132A42] hover:bg-[#1B3753] text-[#BDD0E2] rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                data-testid="member-detail-pin-confirm"
                                onClick={verifyPinAndSave}
                                disabled={pinLoading || !isValidStaffPin(pinValue)}
                                className="flex-1 py-2.5 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg text-sm font-medium transition-colors disabled:opacity-50"
                            >
                                {pinLoading ? 'Verifying...' : 'Confirm'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {/* Direct ID Capture / Update Modal */}
            <IdCaptureModal
                isOpen={showIdCapture}
                idType={activeMember.id_type || 'drivers_license'}
                onClose={() => setShowIdCapture(false)}
                onComplete={handleIdCaptureComplete}
                onUseHardwareScanner={typeof onOpenIdScanner === 'function' ? () => onOpenIdScanner(activeMember) : undefined}
                onEnterByHand={typeof onOpenIdScanner === 'function' ? () => onOpenIdScanner(activeMember) : startEdit}
                onReleaseFaceReader={onReleaseFaceReader}
            />
        </div>
    );
}
