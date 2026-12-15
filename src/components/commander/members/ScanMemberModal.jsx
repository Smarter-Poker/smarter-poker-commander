/**
 * Scan Member QR Code Modal (Local Override — Low-Light Camera Torch Integration)
 * Local override of `@smarter-poker/commander-shared/components/commander/members/ScanMemberModal`
 * adding app-local `cameraLifecycle.js` low-light Torch / Flashlight illumination toggle
 * (`isCameraTorchSupported` / `setCameraTorch`) for dim poker room cameras while preserving
 * all shared member scan lookup contracts and named exports.
 *
 * Cross-browser camera scanner (native BarcodeDetector + registered WASM fallback
 * for iPad/iPhone Safari & Firefox) + manual / USB keyboard-wedge QR entry.
 *
 * Accepts ANY club member card QR code (CMD-..., STAFF-..., club member numbers,
 * or /check-in/<code> URLs) and validates club ownership server-side via
 * POST /api/commander/members/scan (which strictly rejects cards from other clubs).
 *
 * NO EMOJIS (per /no-emoji-commander)
 */
import { useState, useRef, useEffect, useCallback } from 'react';
import { useRouter } from 'next/router';
import { X, ScanLine, Camera, AlertCircle, CheckCircle2, User, Clock, Star, Loader2, Flashlight } from 'lucide-react';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { legibleText } from '@smarter-poker/commander-shared/lib/commander/sdBlue';
import { decodeQrFromSource, isQrDecodingSupported } from '../../../lib/commander/qrDecode.js';
import { isCameraTorchSupported, setCameraTorch } from '../../../lib/commander/cameraLifecycle';

const TIER_COLORS = {
    daily: '#1054AE',
    weekly: '#1054AE',
    monthly: '#1054AE',
    yearly: '#1054AE',
    standard: '#BDD0E2',
    gold: '#1054AE',
    platinum: '#A9BDD1',
    vip: '#1054AE',
};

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

/**
 * Extract normalized scan token from raw QR code, /check-in/<code> URL, or member number.
 */
export function normalizeScanCode(rawInput) {
    if (rawInput == null) return '';
    const val = String(rawInput).replace(/[\x00-\x1F\x7F]+/g, '').trim();
    if (!val) return '';

    const checkInMatch = val.match(/\/check-in\/([^/?#]+)/i);
    if (checkInMatch && checkInMatch[1]) {
        try {
            return decodeURIComponent(checkInMatch[1]).trim();
        } catch {
            return checkInMatch[1].trim();
        }
    }

    if (/^https?:\/\//i.test(val)) {
        try {
            const parsed = new URL(val);
            const qCode =
                parsed.searchParams.get('code') ||
                parsed.searchParams.get('qr_code') ||
                parsed.searchParams.get('member_number');
            if (qCode) return qCode.trim();
        } catch {
            // Fall through to raw value
        }
    }

    return val;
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

const FACING_STORAGE_KEY = 'commander_scan_modal_facing_v1';

function readSavedFacingMode() {
    try {
        const saved = typeof window !== 'undefined' && window.localStorage?.getItem(FACING_STORAGE_KEY);
        return saved === 'user' || saved === 'environment' ? saved : 'environment';
    } catch {
        return 'environment';
    }
}

export function isStructuredMemberScanInput(value) {
    const trimmed = String(value || '').trim();
    if (!trimmed) return false;
    return (
        /^CMDV2\.[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_-]{1,64}\.\d+\.[0-9a-f]{12,64}$/i.test(trimmed) ||
        /^(CMD-|STAFF-|MBR-|SP-)[A-Za-z0-9-]{4,}$/i.test(trimmed) ||
        /\/check-in\/[^/?#]+/i.test(trimmed) ||
        /[?&](?:code|qr|qr_code|member_number)=[^&]+/i.test(trimmed)
    );
}

export async function executeMemberScanLookup({
    qrCode,
    venueId,
    fetchImpl = commanderFetch,
    onOfflineLookup,
} = {}) {
    const normalized = normalizeScanCode(qrCode);
    if (!normalized) {
        return { ok: false, error: 'Enter A QR Code', offline: false };
    }

    const tryOfflineFallback = async (onlineError) => {
        if (typeof onOfflineLookup !== 'function') {
            return { ok: false, error: onlineError, offline: false };
        }
        try {
            const offlineResult = await onOfflineLookup(normalized);
            if (!isPlainObject(offlineResult)) {
                return { ok: false, error: onlineError, offline: false };
            }
            if (offlineResult.ok === true && offlineResult.member) {
                return {
                    ok: true,
                    member: offlineResult.member,
                    offline: true,
                    code: offlineResult.code,
                };
            }
            if (offlineResult.ok === false) {
                const offlineError =
                    (typeof offlineResult.error === 'string' && offlineResult.error.trim()) ||
                    onlineError;
                return {
                    ok: false,
                    error: offlineError,
                    code: offlineResult.code,
                    offline: true,
                };
            }
            return { ok: false, error: onlineError, offline: false };
        } catch (offlineErr) {
            return {
                ok: false,
                error: offlineErr?.message || onlineError,
                offline: true,
            };
        }
    };

    let res;
    try {
        // Always perform lookup without recording a visit here; visit count is
        // incremented once when staff explicitly clicks Check In (either via
        // parent onCheckIn or the modal's /api/commander/members/checkin call).
        res = await fetchImpl('/api/commander/members/scan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                qr_code: normalized,
                venue_id: venueId,
                record_visit: false,
            }),
        });
    } catch (err) {
        return tryOfflineFallback(err?.message || 'Member Not Found');
    }

    const data = await res.json().catch(() => null);
    if (typeof res.status === 'number' && res.status >= 502) {
        const gatewayError = extractError(data, `Member Lookup Failed (${res.status})`);
        return tryOfflineFallback(gatewayError);
    }

    if (!res.ok || !data?.success) {
        return {
            ok: false,
            error: extractError(data, `Member Lookup Failed (${res.status})`),
            offline: false,
        };
    }

    const found = apiData(data).member;
    if (!found) {
        return { ok: false, error: 'Member Not Found', offline: false };
    }

    return { ok: true, member: found, offline: false };
}

export default function ScanMemberModal({
    isOpen,
    onClose,
    venueId,
    onMemberFound,
    onCheckIn,
    onAddToWaitlist,
    onWaitlist,
    onViewProfile,
    onOpenCashier,
    onCashier,
    onAddComp,
    onNavigate,
    onOfflineLookup,
}) {
    const router = useRouter();
    const [scanning, setScanning] = useState(false);
    const [cameraPaused, setCameraPaused] = useState(false);
    const [torchSupported, setTorchSupported] = useState(false);
    const [torchOn, setTorchOn] = useState(false);
    const [loading, setLoading] = useState(false);
    const [actionBusy, setActionBusy] = useState(false);
    const [actionNotice, setActionNotice] = useState('');
    const [error, setError] = useState('');
    const [member, setMember] = useState(null);
    const [offlineVerified, setOfflineVerified] = useState(false);
    const [manualCode, setManualCode] = useState('');
    const [facingMode, setFacingMode] = useState(readSavedFacingMode);
    const videoRef = useRef(null);
    const manualInputRef = useRef(null);
    const streamRef = useRef(null);
    const scanTimerRef = useRef(null);
    const scanInFlightRef = useRef(false);
    const mountedRef = useRef(true);
    const startReqIdRef = useRef(0);
    const lastAutoLookupRef = useRef('');
    const lastAttemptRef = useRef({ code: '', at: 0 });
    const lookupMemberRef = useRef(null);

    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const stopScanning = useCallback(() => {
        startReqIdRef.current += 1;
        if (scanTimerRef.current) {
            clearTimeout(scanTimerRef.current);
            scanTimerRef.current = null;
        }
        scanInFlightRef.current = false;
        if (streamRef.current) {
            streamRef.current.getTracks().forEach(t => {
                try { t.onended = null; t.stop(); } catch { /* ignore */ }
            });
            streamRef.current = null;
        }
        if (videoRef.current) {
            try { videoRef.current.srcObject = null; } catch { /* ignore */ }
        }
        setTorchOn(false);
        setTorchSupported(false);
        setScanning(false);
        setCameraPaused(false);
    }, []);

    const lookupMember = useCallback(async (qrCode, { force = false } = {}) => {
        const normalized = normalizeScanCode(qrCode);
        if (!normalized) {
            setError('Enter A QR Code');
            return;
        }
        const now = Date.now();
        if (!force && lastAttemptRef.current.code === normalized && now - lastAttemptRef.current.at < 1200) {
            return;
        }
        lastAttemptRef.current = { code: normalized, at: now };
        lastAutoLookupRef.current = String(qrCode || '').trim();
        setLoading(true);
        setError('');
        setActionNotice('');
        setOfflineVerified(false);
        try {
            const outcome = await executeMemberScanLookup({
                qrCode: normalized,
                venueId,
                fetchImpl: commanderFetch,
                onOfflineLookup,
            });
            if (!mountedRef.current) return;
            if (!outcome.ok || !outcome.member) {
                throw new Error(outcome.error || 'Member Not Found');
            }
            setMember(outcome.member);
            setOfflineVerified(Boolean(outcome.offline));
            broadcastChange('members');
            if (onMemberFound) onMemberFound(outcome.member);
        } catch (err) {
            if (mountedRef.current) {
                setError(err?.message || 'Member Not Found');
            }
        } finally {
            if (mountedRef.current) {
                setLoading(false);
            }
        }
    }, [venueId, onMemberFound, onOfflineLookup]);
    lookupMemberRef.current = lookupMember;

    const scheduleScanTick = useCallback(() => {
        if (!streamRef.current) return;
        if (scanTimerRef.current) {
            clearTimeout(scanTimerRef.current);
            scanTimerRef.current = null;
        }
        scanTimerRef.current = setTimeout(async () => {
            if (!streamRef.current || !videoRef.current) return;
            if (videoRef.current.readyState < 2 || scanInFlightRef.current) {
                scheduleScanTick();
                return;
            }
            scanInFlightRef.current = true;
            try {
                const decoded = await decodeQrFromSource(videoRef.current);
                if (decoded.ok && decoded.value) {
                    const normalized = normalizeScanCode(decoded.value);
                    if (normalized && normalized.length >= 3 && normalized.length <= 160) {
                        stopScanning();
                        await lookupMemberRef.current?.(normalized);
                        return;
                    }
                } else if (decoded.reason === 'unsupported') {
                    stopScanning();
                    setError('Camera QR Scanner Is Unsupported On This Browser. Use Bluetooth / USB Scanner Or Manual Entry Below.');
                    return;
                }
            } catch (e) {
                console.warn('[ScanMemberModal] QR decode warning:', e?.message || e);
            } finally {
                scanInFlightRef.current = false;
            }
            if (streamRef.current) scheduleScanTick();
        }, 220);
    }, [stopScanning]);

    const startScanning = useCallback(async (preferredFacing) => {
        const targetFacing = preferredFacing || facingMode;
        try { window.localStorage?.setItem(FACING_STORAGE_KEY, targetFacing); } catch { /* ignore */ }
        stopScanning();
        const reqId = startReqIdRef.current;
        setError('');
        setActionNotice('');
        setCameraPaused(false);
        setMember(null);
        setOfflineVerified(false);
        const supported = await isQrDecodingSupported();
        if (!mountedRef.current || startReqIdRef.current !== reqId) return;
        if (!supported) {
            setError('Camera QR Scanner Is Unsupported On This Browser. Use Bluetooth / USB Scanner Or Manual Entry Below.');
            return;
        }
        try {
            let stream = null;
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode: { ideal: targetFacing }, width: { ideal: 640 }, height: { ideal: 480 } }
                });
            } catch {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { width: { ideal: 640 }, height: { ideal: 480 } }
                });
            }
            if (!mountedRef.current || startReqIdRef.current !== reqId) {
                try { stream?.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
                return;
            }
            const videoTrack = stream?.getVideoTracks?.()?.[0];
            if (videoTrack) {
                videoTrack.onended = () => {
                    if (mountedRef.current && streamRef.current === stream) {
                        setCameraPaused(true);
                    }
                };
            }
            setTorchSupported(isCameraTorchSupported(videoTrack));
            setTorchOn(false);
            streamRef.current = stream;
            setScanning(true);
        } catch {
            if (mountedRef.current && startReqIdRef.current === reqId) {
                stopScanning();
                setError('Camera Access Denied. Use Bluetooth / USB Scanner Or Manual Entry Below.');
            }
        }
    }, [facingMode, stopScanning]);

    const handleToggleTorch = async () => {
        const track = streamRef.current?.getVideoTracks?.()?.[0];
        if (!track || !torchSupported) return;
        const outcome = await setCameraTorch(track, !torchOn);
        if (outcome.ok) {
            setTorchOn(outcome.torch);
        } else {
            setTorchSupported(false);
        }
    };

    // Auto-recover camera after iPad / Safari PWA tab resume when track silently ended
    useEffect(() => {
        if (!isOpen || !scanning) return undefined;
        const onVisibility = () => {
            if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
            const track = streamRef.current?.getVideoTracks?.()?.[0];
            if (!track || track.readyState === 'ended') {
                setCameraPaused(true);
                startScanning(facingMode);
            }
        };
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [isOpen, scanning, facingMode, startScanning]);

    // Attach camera stream once the <video> element mounts and start decode loop
    useEffect(() => {
        if (!scanning || !streamRef.current || !videoRef.current) return undefined;
        let cancelled = false;
        const videoEl = videoRef.current;
        videoEl.srcObject = streamRef.current;
        videoEl.play().catch(() => {}).finally(() => {
            if (!cancelled && streamRef.current) scheduleScanTick();
        });
        return () => {
            cancelled = true;
            try { videoEl.srcObject = null; } catch { /* ignore */ }
        };
    }, [scanning, scheduleScanTick]);

    // Auto-focus the Bluetooth / USB wedge input whenever the modal is ready for a scan
    useEffect(() => {
        if (!isOpen || member || loading || scanning) return undefined;
        const t = setTimeout(() => {
            try { manualInputRef.current?.focus(); } catch { /* ignore */ }
        }, 40);
        return () => clearTimeout(t);
    }, [isOpen, member, loading, scanning]);

    // Auto-lookup when a Bluetooth / USB scanner without Enter suffix types a structured QR payload
    useEffect(() => {
        if (!isOpen || member || loading || scanning) return undefined;
        const trimmed = manualCode.trim();
        if (!trimmed) {
            lastAutoLookupRef.current = '';
            return undefined;
        }
        if (trimmed === lastAutoLookupRef.current) return undefined;
        if (!isStructuredMemberScanInput(trimmed)) return undefined;
        const t = setTimeout(() => {
            if (trimmed === lastAutoLookupRef.current) return;
            lastAutoLookupRef.current = trimmed;
            lookupMemberRef.current?.(trimmed);
        }, 260);
        return () => clearTimeout(t);
    }, [isOpen, member, loading, scanning, manualCode]);

    // Capture global Bluetooth / USB hardware-wedge scans while this modal is open
    useEffect(() => {
        if (!isOpen || loading) return undefined;
        const onHardwareScan = (event) => {
            if (event?.defaultPrevented) return;
            const parsed = event?.detail;
            if (!parsed || (parsed.kind !== 'member_card' && parsed.kind !== 'barcode_id')) return;
            const code = parsed.code || parsed.raw;
            if (!code) return;
            event.preventDefault();
            stopScanning();
            setManualCode(code);
            lookupMemberRef.current?.(code);
        };
        window.addEventListener('commander-hardware-scan', onHardwareScan);
        return () => window.removeEventListener('commander-hardware-scan', onHardwareScan);
    }, [isOpen, loading, stopScanning]);

    useEffect(() => () => stopScanning(), [stopScanning]);

    const handleClose = () => {
        stopScanning();
        setMember(null);
        setOfflineVerified(false);
        setError('');
        setActionNotice('');
        setManualCode('');
        onClose();
    };

    const getMemberFullName = (m) => (
        [m?.first_name, m?.last_name].filter(Boolean).join(' ').trim()
        || String(m?.name || m?.member_name || m?.player_name || m?.display_name || '').trim()
    );

    const handleCheckIn = async () => {
        if (!member || actionBusy) return;
        setError('');
        setActionNotice('');
        setActionBusy(true);
        try {
            if (onCheckIn) {
                await onCheckIn(member);
                return;
            }
            const res = await commanderFetch('/api/commander/members/checkin', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ member_id: member.id, venue_id: venueId || member.venue_id }),
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data?.success) {
                throw new Error(extractError(data, `Check-In Failed (${res.status})`));
            }
            setMember(prev => prev ? { ...prev, total_visits: (prev.total_visits || 0) + 1 } : prev);
            setActionNotice('Member Checked In');
            broadcastChange('members');
        } catch (err) {
            setError(err?.message || 'Check-In Failed');
        } finally {
            setActionBusy(false);
        }
    };

    const handleAddToWaitlist = () => {
        if (!member) return;
        const waitlistHandler = onAddToWaitlist || onWaitlist;
        if (waitlistHandler) {
            waitlistHandler(member);
            return;
        }
        const name = getMemberFullName(member);
        navigateCommanderRoute(
            `/commander/waitlist/desk?member=${encodeURIComponent(name)}&member_id=${encodeURIComponent(member.id)}`,
            { router, onNavigate },
        );
        handleClose();
    };

    const handleViewProfile = () => {
        if (!member) return;
        if (onViewProfile) {
            onViewProfile(member);
            return;
        }
        navigateCommanderRoute(
            `/commander/members/${encodeURIComponent(member.id)}`,
            { router, onNavigate },
        );
        handleClose();
    };

    const handleOpenCashier = () => {
        if (!member) return;
        const handler = onOpenCashier || onCashier || onAddComp;
        if (handler) {
            handler(member);
            return;
        }
        const name = getMemberFullName(member);
        navigateCommanderRoute(
            `/commander/cashier?action=addtime&member=${encodeURIComponent(name)}&member_id=${encodeURIComponent(member.id)}`,
            { router, onNavigate },
        );
        handleClose();
    };

    if (!isOpen) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
            <div className="absolute inset-0 bg-black/60" onClick={handleClose} />
            <div className="relative bg-[#0A1829] rounded-xl w-full max-w-md max-h-[90vh] overflow-y-auto border border-[#445E77] shadow-2xl">
                <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] p-4 flex items-center justify-between z-10">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-full flex items-center justify-center">
                            <ScanLine className="w-5 h-5 text-[#F2F7FF]" />
                        </div>
                        <h2 className="text-lg font-bold text-[#F2F7FF]">Scan Member Card</h2>
                    </div>
                    <button type="button" onClick={handleClose} aria-label="Close Scan Member Modal" className="p-2 hover:bg-[#132A42] rounded-lg"><X className="w-5 h-5 text-[#BDD0E2]" /></button>
                </div>
                <div className="p-4 space-y-4">
                    {error && <div className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg flex items-center gap-2" role="alert"><AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" /><p className="text-sm text-[#EF4444]">{error}</p></div>}
                    {actionNotice && <div className="p-3 bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-lg flex items-center gap-2" role="status"><CheckCircle2 className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" /><p className="text-sm text-[#F2F7FF]">{actionNotice}</p></div>}
                    {loading && <div className="text-center py-8"><Loader2 className="w-8 h-8 text-[#F2F7FF] animate-spin mx-auto mb-2" /><p className="text-sm text-[#BDD0E2]">Looking Up Member...</p></div>}

                    {member && !loading && (
                        <div className="bg-[#040D18] rounded-xl p-4 space-y-3">
                            <div className="flex items-center gap-3">
                                <div className="w-14 h-14 bg-[#132A42] rounded-full flex items-center justify-center overflow-hidden">
                                    {(member.effective_photo_url || member.photo_url) ? <img src={member.effective_photo_url || member.photo_url} alt="" className="w-14 h-14 rounded-full object-cover" /> : <User className="w-7 h-7 text-[#BDD0E2]" />}
                                </div>
                                <div className="flex-1">
                                    <h3 className="text-lg font-bold text-[#F2F7FF]">{getMemberFullName(member) || 'Member'}</h3>
                                    <div className="flex items-center flex-wrap gap-2">
                                        <span className="text-xs font-mono text-[#F2F7FF]">{member.member_number}</span>
                                        <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ backgroundColor: (TIER_COLORS[member.membership_tier] || '#BDD0E2') + '20', color: legibleText(TIER_COLORS[member.membership_tier] || '#BDD0E2') }}>{member.membership_tier?.toUpperCase()}</span>
                                        {offlineVerified && (
                                            <span
                                                data-testid="scan-offline-verified-badge"
                                                className="text-xs px-2 py-0.5 rounded-full font-medium bg-[#0C55C0]/20 border border-[#1054AE]/40 text-[#F2F7FF]"
                                            >
                                                Offline Verified
                                            </span>
                                        )}
                                    </div>
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-2 text-sm">
                                <div className="flex items-center gap-1.5 text-[#BDD0E2]"><Clock className="w-3.5 h-3.5" /><span>{member.total_visits || 0} Visits</span></div>
                                <div className="flex items-center gap-1.5 text-[#BDD0E2] capitalize"><Star className="w-3.5 h-3.5" /><span>{member.membership_status || 'Active'}</span></div>
                            </div>
                            <div className="grid grid-cols-2 gap-2 pt-2">
                                <button type="button" onClick={handleCheckIn} disabled={actionBusy} className="py-2.5 bg-[#0C55C0] hover:bg-[#0A4AA8] disabled:opacity-50 text-white rounded-lg text-sm font-medium transition-colors">
                                    {actionBusy ? 'Checking In...' : 'Check In'}
                                </button>
                                <button type="button" onClick={handleAddToWaitlist} className="py-2.5 bg-[#132A42] hover:bg-[#1B3753] text-[#F2F7FF] rounded-lg text-sm font-medium transition-colors">
                                    Add To Waitlist
                                </button>
                                <button type="button" onClick={handleViewProfile} className="py-2.5 bg-[#132A42] hover:bg-[#1B3753] text-[#F2F7FF] rounded-lg text-sm font-medium transition-colors">
                                    View Profile
                                </button>
                                <button type="button" onClick={handleOpenCashier} className="py-2.5 bg-[#132A42] hover:bg-[#1B3753] text-[#F2F7FF] rounded-lg text-sm font-medium transition-colors">
                                    Open Cashier
                                </button>
                            </div>
                            <button type="button" onClick={() => { setMember(null); setOfflineVerified(false); setActionNotice(''); startScanning(); }} className="w-full py-2 text-[#F2F7FF] text-sm font-medium">Scan Another Card</button>
                        </div>
                    )}

                    {!member && !loading && (
                        <>
                            {scanning ? (
                                <div className="space-y-3">
                                    <div className="relative rounded-xl overflow-hidden bg-black">
                                        <video ref={videoRef} autoPlay playsInline muted className="w-full aspect-[4/3] object-cover" />
                                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none"><div className="w-48 h-48 border-2 border-[#1054AE] rounded-xl" /></div>
                                        {torchSupported && (
                                            <button
                                                type="button"
                                                data-testid="scan-member-torch-toggle"
                                                aria-pressed={torchOn}
                                                onClick={handleToggleTorch}
                                                className={`absolute top-2.5 right-2.5 px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 border transition-colors ${
                                                    torchOn
                                                        ? 'bg-[#0C55C0] border-[#1054AE] text-white'
                                                        : 'bg-[#040D18]/80 border-[#445E77] text-[#F2F7FF]'
                                                }`}
                                            >
                                                <Flashlight className="w-3.5 h-3.5" />
                                                {torchOn ? 'Torch On' : 'Torch'}
                                            </button>
                                        )}
                                        {cameraPaused && (
                                            <div className="absolute inset-0 bg-[#040D18]/85 flex flex-col items-center justify-center gap-2 p-4">
                                                <p className="text-sm font-semibold text-[#F2F7FF]">Camera Paused</p>
                                                <button
                                                    type="button"
                                                    onClick={() => startScanning(facingMode)}
                                                    className="px-4 py-2 bg-[#0C55C0] hover:bg-[#0A4AA8] text-white rounded-lg text-sm font-medium"
                                                >
                                                    Resume Camera
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                    <p className="text-center text-sm text-[#BDD0E2]">Hold The Member Card QR Code In View</p>
                                    <div className={`grid gap-2 ${torchSupported ? 'grid-cols-3' : 'grid-cols-2'}`}>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const next = facingMode === 'environment' ? 'user' : 'environment';
                                                setFacingMode(next);
                                                startScanning(next);
                                            }}
                                            className="w-full py-2.5 bg-[#132A42] text-[#F2F7FF] rounded-lg text-sm font-medium"
                                        >
                                            Flip Camera
                                        </button>
                                        {torchSupported && (
                                            <button
                                                type="button"
                                                onClick={handleToggleTorch}
                                                className={`w-full py-2.5 rounded-lg text-sm font-medium ${
                                                    torchOn ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#F2F7FF]'
                                                }`}
                                            >
                                                {torchOn ? 'Light On' : 'Light'}
                                            </button>
                                        )}
                                        <button type="button" onClick={stopScanning} className="w-full py-2.5 bg-[#132A42] text-[#BDD0E2] rounded-lg text-sm font-medium">Stop Camera</button>
                                    </div>
                                </div>
                            ) : (
                                <button type="button" onClick={() => startScanning()} className="w-full py-8 border-2 border-dashed border-[#445E77] rounded-xl flex flex-col items-center gap-3 hover:border-[#1054AE] transition-colors">
                                    <Camera className="w-10 h-10 text-[#BDD0E2]" />
                                    <span className="text-sm font-medium text-[#F2F7FF]">Open Camera To Scan</span>
                                    <span className="text-xs text-[#9FB3C8]">Scan A Member QR Code Card</span>
                                </button>
                            )}
                            <div className="border-t border-[#445E77] pt-4">
                                <p className="text-xs text-[#BDD0E2] mb-2">Or Scan With Bluetooth / USB Reader Or Enter Card Code:</p>
                                <div className="flex gap-2">
                                    <input
                                        ref={manualInputRef}
                                        type="text"
                                        value={manualCode}
                                        onChange={e => setManualCode(e.target.value)}
                                        className="flex-1 px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-lg text-[#F2F7FF] text-sm focus:border-[#1054AE] focus:outline-none"
                                        placeholder="CMD-1996-ABC12345 Or Member #"
                                        onKeyDown={e => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                const liveValue = (e.currentTarget?.value ?? manualCode).trim();
                                                lookupMember(liveValue, { force: true });
                                            }
                                        }}
                                    />
                                    <button type="button" onClick={() => lookupMember(manualCode.trim(), { force: true })} className="px-4 py-2.5 bg-[#0C55C0] text-white rounded-lg text-sm font-medium">Look Up</button>
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
