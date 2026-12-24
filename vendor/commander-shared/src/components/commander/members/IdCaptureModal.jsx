/**
 * ID CAPTURE - front and back of a licence, on a tablet or phone
 *
 * Replaces a hardware ID scanner. The camera finds the card in frame, corrects
 * its perspective, and the back's PDF417 barcode is decoded into the AAMVA
 * record: name, date of birth, address, licence number, expiry and state. Those
 * fields (and ephemeral scaled JPEG crops for the club's private Smarter.Poker
 * database) are handed to the member form. A hardware scanner, where a club has
 * one, produces the same payload and goes through the same parser.
 *
 * NO EMOJIS - Lucide icons only (per /no-emoji-commander)
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY NO IMAGE EVER REACHES THIS DEVICE
 * ─────────────────────────────────────────────────────────────────────────────
 * Four decisions close every way an ID photograph normally escapes onto the
 * tablet or phone:
 *
 *  1. getUserMedia ONLY. There is deliberately no file input in this component.
 *     `<input type="file" capture>` hands the job to the native camera app,
 *     and on both iOS and Android that writes the photograph to the camera
 *     roll, where it stays after the member is registered. A MediaStream frame
 *     never touches the photo library.
 *
 *  2. No object URLs, no data URLs, no downloads in this modal. Frames are
 *     drawn straight from ImageData to a canvas. Ephemeral JPEG encoding for
 *     private club database storage is delegated exclusively to
 *     ephemeralIdImage.mjs, which collapses every temporary canvas in finally.
 *
 *  3. No storage API and no network upload inside this modal. Nothing is
 *     written to localStorage, sessionStorage, IndexedDB or a cache.
 *
 *  4. Buffers are overwritten with zeroes before being dropped, and the canvas
 *     backing stores are collapsed to 0x0, on every exit path and before
 *     onComplete() runs.
 */

import { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
    X, RotateCcw, Check, AlertCircle, Loader2, ShieldCheck,
    ScanLine, ChevronRight, CreditCard,
} from 'lucide-react';

import { createScanClient } from '../../../lib/docscan/scanClient';
import { frameFromVideo } from '../../../lib/docscan/imageSource';
import {
    CARD_ASPECT, fallbackQuad, scaleQuad, quadMotion, validateQuad, outputSizeFor,
} from '../../../lib/docscan/pipeline.mjs';
import { decodePdf417FromCandidates } from '../../../lib/idscan/pdf417.mjs';
import { parseAamva, ageOn, isExpired } from '../../../lib/idscan/aamva.mjs';
import { COMPLETE_ID_SCAN_SCORE, scoreIdScan, missingIdScanFields, supplementIdScanFromFront } from '../../../lib/idscan/crossCheck.mjs';
import { readLicenceFace, hasFaceReader } from '../../../lib/idscan/licenceFace.mjs';
import { parseMrz } from '../../../lib/idscan/mrz.mjs';
import {
    encodeEphemeralIdCrop,
    encodeEphemeralIdCanvas,
    encodeIdPortraitPhoto,
    assessPortraitImageQuality,
} from '../../../lib/idscan/ephemeralIdImage.mjs';

const PORTRAIT_REGION = Object.freeze({
    xRatio: 0.03,
    yRatio: 0.16,
    wRatio: 0.30,
    hRatio: 0.66,
});

const LIVE_DETECT_DIM = 384;
const DETECT_INTERVAL_MS = 120;
const FACE_READ_TIMEOUT_MS = 15000;
const PASSPORT_ASPECT = 1.42;

const AUTO = {
    minConfidence: 0.40,
    minSupport: 0.40,
    maxMotion: 0.015,
    minSharpness: 24,
    stableFrames: 4,
};

const SIDES = {
    front: {
        key: 'front',
        title: 'Front Of ID',
        hint: 'Position The Front Of The ID Inside The Frame',
        purpose: 'Confirms The Card And Its Photo',
    },
    back: {
        key: 'back',
        title: 'Back Of ID',
        hint: 'Position The Barcode Side Inside The Frame',
        purpose: 'Holds The Barcode With The Member Details',
    },
};

/** Overwrite then release. Point 4 of the note above. */
function wipe(buffer) {
    try {
        if (buffer && typeof buffer.fill === 'function') buffer.fill(0);
    } catch (_err) {
        // A detached buffer is already gone, which is the outcome we wanted.
    }
}

function collapseCanvas(canvas) {
    if (!canvas) return;
    try {
        canvas.width = 0;
        canvas.height = 0;
    } catch (_err) { /* already detached */ }
}

function buildRotated180Canvas(sourceCanvas) {
    const rotated = document.createElement('canvas');
    rotated.width = sourceCanvas.width;
    rotated.height = sourceCanvas.height;
    const ctx = rotated.getContext('2d');
    ctx.translate(rotated.width, rotated.height);
    ctx.rotate(Math.PI);
    ctx.drawImage(sourceCanvas, 0, 0);
    return rotated;
}

function encodeFrontCapture(front, rotated180, idType = 'drivers_license') {
    if (!front) return { frontImg: null, portraitPhotoUrl: null, portraitQuality: null };
    const effectiveIdType = idType || 'drivers_license';
    if (!rotated180 || typeof document === 'undefined') {
        return {
            frontImg: encodeEphemeralIdCrop(front),
            portraitPhotoUrl: encodeIdPortraitPhoto(front, { idType: effectiveIdType }),
            portraitQuality: assessPortraitImageQuality(front, PORTRAIT_REGION),
        };
    }
    let srcCanvas = null;
    let rotatedCanvas = null;
    let rgbaCopy = null;
    try {
        srcCanvas = document.createElement('canvas');
        srcCanvas.width = front.width;
        srcCanvas.height = front.height;
        const srcCtx = srcCanvas.getContext('2d');
        rgbaCopy = new Uint8ClampedArray(front.data);
        srcCtx.putImageData(new ImageData(rgbaCopy, front.width, front.height), 0, 0);
        wipe(rgbaCopy);
        rgbaCopy = null;
        rotatedCanvas = buildRotated180Canvas(srcCanvas);
        return {
            frontImg: encodeEphemeralIdCanvas(rotatedCanvas),
            portraitPhotoUrl: encodeIdPortraitPhoto(rotatedCanvas, { idType: effectiveIdType }),
            portraitQuality: assessPortraitImageQuality(rotatedCanvas, PORTRAIT_REGION),
        };
    } catch (_err) {
        return {
            frontImg: encodeEphemeralIdCrop(front),
            portraitPhotoUrl: encodeIdPortraitPhoto(front, { idType: effectiveIdType }),
            portraitQuality: assessPortraitImageQuality(front, PORTRAIT_REGION),
        };
    } finally {
        wipe(rgbaCopy);
        collapseCanvas(rotatedCanvas);
        collapseCanvas(srcCanvas);
    }
}

function withTimeout(promise, ms, onTimeout = null) {
    let timer = null;
    return Promise.race([
        promise.finally(() => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        }),
        new Promise((resolve) => {
            timer = setTimeout(() => {
                timer = null;
                if (typeof onTimeout === 'function') onTimeout();
                resolve(null);
            }, ms);
        }),
    ]);
}

function buildIdImages(frontImg, backImg) {
    if (!frontImg && !backImg) return null;
    return { ...(frontImg ? { front: frontImg } : {}), ...(backImg ? { back: backImg } : {}) };
}

function isPassportFront(side, idType, parsed) {
    return side === 'front' && Boolean(
        idType === 'passport'
        || parsed?.fields?.id_type === 'passport'
        || parsed?.meta?.format === 'TD3',
    );
}

const STILL_NO_CAMERA_TITLE = 'Still No Camera';
const STILL_NO_CAMERA_BODY = 'No Camera Is Connected To This Computer. Plug One In And Try Again, Or Use The ID Scanner Or Enter The Details By Hand.';

export default function IdCaptureModal({
    isOpen,
    onClose,
    onComplete,
    onUseHardwareScanner,
    onEnterByHand,
    onReleaseFaceReader,
    idType = 'drivers_license',
}) {
    // camera | processing | confirm
    const [phase, setPhase] = useState('camera');
    const [side, setSide] = useState('front');
    const [status, setStatus] = useState('Position The ID Inside The Frame');
    const [processingLabel, setProcessingLabel] = useState('Straightening ID...');
    const [detected, setDetected] = useState(false);
    const [stability, setStability] = useState(0);
    const [autoCapture, setAutoCapture] = useState(true);
    const [cameraError, setCameraError] = useState(null);
    const [checkingCamera, setCheckingCamera] = useState(false);
    const [decodeState, setDecodeState] = useState(null); // null | 'unsupported' | 'not-found' | 'face' | 'ok'
    const [parsed, setParsed] = useState(null);
    const [captured, setCaptured] = useState({ front: false, back: false });
    const [busy, setBusy] = useState(false);

    const videoRef = useRef(null);
    const overlayRef = useRef(null);
    const previewRef = useRef(null);

    const streamRef = useRef(null);
    const clientRef = useRef(null);
    // Stream acquisition and frame loops have different lifetimes. Replacing
    // an interrupted stream must never cancel the mounted frame loops.
    const cameraGenerationRef = useRef(0);
    const cameraPendingRef = useRef(null);
    // Set by "Try Again" so a second failure says it is still failing. Without
    // it the same words were redrawn and the button looked dead.
    const retriedRef = useRef(false);
    const mountedRef = useRef(true);
    const sessionTokenRef = useRef(0);
    const capturingRef = useRef(false);
    const detectBusyRef = useRef(false);
    const pausedRef = useRef(false);
    const autoCaptureRef = useRef(autoCapture);
    autoCaptureRef.current = autoCapture;
    const releaseFaceReaderRef = useRef(onReleaseFaceReader);
    releaseFaceReaderRef.current = onReleaseFaceReader;

    const smoothQuadRef = useRef(null);
    const lastQuadRef = useRef(null);
    const detectScaleRef = useRef(1);
    const detectWidthRef = useRef(0);
    const stableCountRef = useRef(0);

    // The only places raw pixels live. Both are wiped on every exit path.
    const cropRef = useRef(null);       // { data, width, height } current side
    const frontCropRef = useRef(null);  // front side, kept until finish or cancel
    const frontOrientationRef = useRef('upright'); // 'upright' | 'rotated180'
    const frontFieldsRef = useRef(null);
    const frontReadCacheRef = useRef(null);
    const frontReadAttemptedRef = useRef(false);

    const targetAspect = idType === 'passport' ? PASSPORT_ASPECT : CARD_ASPECT;

    if (!clientRef.current && typeof window !== 'undefined' && isOpen) {
        clientRef.current = createScanClient();
    }

    // ── teardown ────────────────────────────────────────────────────────────

    const stopCamera = useCallback(() => {
        cameraGenerationRef.current += 1;
        cameraPendingRef.current = null;
        const stream = streamRef.current;
        streamRef.current = null;
        if (stream) stream.getTracks().forEach((t) => t.stop());
        const video = videoRef.current;
        if (video) {
            try { video.pause(); } catch (_e) { /* already stopped */ }
            video.srcObject = null;
        }
    }, []);

    /** Every exit runs this. There is no path out that leaves pixels behind. */
    const destroyImages = useCallback(() => {
        if (cropRef.current) { wipe(cropRef.current.data); cropRef.current = null; }
        // The front is kept only for fallback face OCR and private club DB
        // handoff on finish, and obeys the exact same zero-fill wipe rule.
        if (frontCropRef.current) { wipe(frontCropRef.current.data); frontCropRef.current = null; }
        frontOrientationRef.current = 'upright';
        frontFieldsRef.current = null;
        frontReadCacheRef.current = null;
        frontReadAttemptedRef.current = false;
        smoothQuadRef.current = null;
        lastQuadRef.current = null;
        collapseCanvas(previewRef.current);
        collapseCanvas(overlayRef.current);
    }, []);

    const releaseFaceReader = useCallback(() => {
        if (typeof releaseFaceReaderRef.current === 'function') {
            try { releaseFaceReaderRef.current(); } catch (_err) { /* ignore release failures */ }
        }
    }, []);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            sessionTokenRef.current += 1;
            stopCamera();
            destroyImages();
            releaseFaceReader();
            if (clientRef.current) { clientRef.current.dispose(); clientRef.current = null; }
        };
    }, [stopCamera, destroyImages, releaseFaceReader]);

    // Capture mounted canvas elements so even an abrupt parent-driven unmount
    // collapses their GPU backing stores after React detaches refs.
    useEffect(() => {
        const previewCanvas = previewRef.current;
        const overlayCanvas = overlayRef.current;
        return () => {
            collapseCanvas(previewCanvas);
            collapseCanvas(overlayCanvas);
        };
    }, [isOpen, phase]);

    const handleClose = useCallback(() => {
        sessionTokenRef.current += 1;
        stopCamera();
        destroyImages();
        releaseFaceReader();
        capturingRef.current = false;
        setBusy(false);
        setParsed(null);
        setCaptured({ front: false, back: false });
        setSide('front');
        setPhase('camera');
        setDecodeState(null);
        setCameraError(null);
        setCheckingCamera(false);
        retriedRef.current = false;
        setProcessingLabel('Straightening ID...');
        onClose();
    }, [stopCamera, destroyImages, releaseFaceReader, onClose]);

    // "Enter By Hand" hands over to the parent's own form. A parent that has
    // not supplied one still gets the plain close it always got.
    const handleEnterByHand = useCallback(() => {
        handleClose();
        if (typeof onEnterByHand === 'function') onEnterByHand();
    }, [handleClose, onEnterByHand]);

    // ── camera ──────────────────────────────────────────────────────────────

    // "Try Again" looks at what is plugged in now, and always says what it found.
    const handleTryAgain = useCallback(async () => {
        const token = sessionTokenRef.current;
        retriedRef.current = true;
        const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
        if (md && typeof md.enumerateDevices === 'function') {
            setCheckingCamera(true);
            let count = null;
            try {
                const devices = await md.enumerateDevices();
                if (Array.isArray(devices)) count = devices.filter((d) => d && d.kind === 'videoinput').length;
            } catch (_err) {
                // The browser would not say. Opening the camera will.
            }
            if (!mountedRef.current || sessionTokenRef.current !== token) return;
            setCheckingCamera(false);
            if (count === 0) {
                setCameraError({ title: STILL_NO_CAMERA_TITLE, body: STILL_NO_CAMERA_BODY });
                return;
            }
        }
        // Clearing the error is what restarts the camera effect below.
        setCameraError(null);
    }, []);

    const startCamera = useCallback(async () => {
        if (cameraPendingRef.current !== null || capturingRef.current || (typeof document !== 'undefined' && document.hidden)) return;
        const token = sessionTokenRef.current;
        if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            setCameraError({
                title: 'Camera Unavailable',
                body: typeof window !== 'undefined' && !window.isSecureContext
                    ? 'Live Capture Needs A Secure Connection. Use The ID Scanner Field Or Enter The Details By Hand.'
                    : 'This Browser Cannot Open A Camera. Use The ID Scanner Field Or Enter The Details By Hand.',
            });
            return;
        }

        stopCamera();
        const generation = cameraGenerationRef.current;
        cameraPendingRef.current = generation;
        const current = () => mountedRef.current && sessionTokenRef.current === token && cameraGenerationRef.current === generation;
        stableCountRef.current = 0;
        smoothQuadRef.current = null;
        lastQuadRef.current = null;
        setStability(0);
        setDetected(false);
        setStatus('Position The ID Inside The Frame');
        setCameraError(null);

        // The rear camera is a preference, not a requirement: a desk terminal
        // with only a front camera must still be able to scan.
        const attempts = [
            { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
            { video: { facingMode: { ideal: 'environment' } }, audio: false },
            { video: true, audio: false },
        ];

        let stream = null;
        let lastError = null;
        try {
            for (const constraints of attempts) {
                if (!current()) return;
                try {
                    stream = await navigator.mediaDevices.getUserMedia(constraints);
                    break;
                } catch (err) {
                    lastError = err;
                    if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError' || err.name === 'NotFoundError')) break;
                }
            }

            if (!current()) {
                if (stream) stream.getTracks().forEach((t) => t.stop());
                return;
            }

            if (!stream) {
                const name = lastError && lastError.name;
                const retried = retriedRef.current;
                setCameraError({
                    title: name === 'NotAllowedError' || name === 'SecurityError' ? (retried ? 'Camera Access Still Blocked' : 'Camera Access Blocked')
                        : name === 'NotFoundError' ? (retried ? STILL_NO_CAMERA_TITLE : 'No Camera Found')
                            : name === 'NotReadableError' ? (retried ? 'Camera Still In Use' : 'Camera In Use')
                                : (retried ? 'Camera Still Unavailable' : 'Camera Unavailable'),
                    body: name === 'NotAllowedError' || name === 'SecurityError'
                        ? 'Allow Camera Access In The Browser Settings, Or Use The ID Scanner Field.'
                        : name === 'NotReadableError'
                            ? 'Another App Or Tab Is Using The Camera. Close It And Try Again.'
                            : 'Use The ID Scanner Field Or Enter The Details By Hand.',
                });
                return;
            }

            const video = videoRef.current;
            if (!video) {
                stream.getTracks().forEach((t) => t.stop());
                return;
            }
            streamRef.current = stream;
            retriedRef.current = false;
            video.srcObject = stream;
            try { await video.play(); } catch (_err) { /* resumes on first gesture */ }
        } finally {
            if (cameraPendingRef.current === generation) cameraPendingRef.current = null;
        }
    }, [stopCamera]);

    // Advance session token when modal opens or closes; wipe and reset all state on close.
    useEffect(() => {
        sessionTokenRef.current += 1;
        if (!isOpen) {
            stopCamera();
            destroyImages();
            releaseFaceReader();
            capturingRef.current = false;
            frontReadAttemptedRef.current = false;
            setPhase('camera');
            setSide('front');
            setParsed(null);
            setCaptured({ front: false, back: false });
            setDecodeState(null);
            setBusy(false);
            setCameraError(null);
            setCheckingCamera(false);
            retriedRef.current = false;
            setProcessingLabel('Straightening ID...');
        }
    }, [isOpen, stopCamera, destroyImages, releaseFaceReader]);

    // Drive camera lifecycle strictly after the <video> element mounts for
    // phase === 'camera', preventing the retake()/goToBack() mount race.
    useEffect(() => {
        if (!isOpen || phase !== 'camera' || cameraError) return undefined;
        startCamera();
        return () => {
            stopCamera();
        };
    }, [isOpen, phase, side, cameraError, startCamera, stopCamera]);

    useEffect(() => {
        if (typeof document === 'undefined') return undefined;
        const onVisibility = () => {
            pausedRef.current = document.hidden;
            if (document.hidden) {
                stableCountRef.current = 0;
                lastQuadRef.current = null;
                smoothQuadRef.current = null;
                setStability(0);
                setDetected(false);
            }
            if (!document.hidden && isOpen && phase === 'camera' && !cameraError && !capturingRef.current) {
                const tracks = streamRef.current?.getVideoTracks?.() || [];
                const allLive = tracks.length > 0 && tracks.every((t) => t.readyState === 'live');
                if (!allLive) {
                    startCamera();
                }
            }
        };
        pausedRef.current = document.hidden;
        document.addEventListener('visibilitychange', onVisibility);
        return () => document.removeEventListener('visibilitychange', onVisibility);
    }, [isOpen, phase, cameraError, startCamera]);

    // ── live detection ──────────────────────────────────────────────────────

    const captureSideRef = useRef(null);

    const runDetection = useCallback(async () => {
        const video = videoRef.current;
        const client = clientRef.current;
        if (!video || !client || !streamRef.current || capturingRef.current || pausedRef.current || detectBusyRef.current) return;
        if (video.readyState < 2 || !video.videoWidth) return;

        const token = sessionTokenRef.current;
        const generation = cameraGenerationRef.current;
        let frame = null;
        detectBusyRef.current = true;
        try {
            frame = frameFromVideo(video, LIVE_DETECT_DIM);
            if (!frame) return;
            detectScaleRef.current = video.videoWidth / frame.width;
            detectWidthRef.current = frame.width;

            const { detection, sharpness } = await client.detect(frame, {
                detectMaxDim: LIVE_DETECT_DIM,
                // An ID-1 card is 1.586:1 and an ISO ID-3 passport bio page is 1.42:1.
                // Telling the detector keeps it locked on the ID instead of the desk.
                preferAspect: targetAspect,
            });
            if (!mountedRef.current || capturingRef.current || pausedRef.current || sessionTokenRef.current !== token || cameraGenerationRef.current !== generation) return;

            if (!detection) {
                stableCountRef.current = 0;
                lastQuadRef.current = null;
                smoothQuadRef.current = null;
                setDetected(false);
                setStability(0);
                setStatus('Position The ID Inside The Frame');
                return;
            }

            const motion = quadMotion(lastQuadRef.current, detection.quad, frame.width, frame.height);
            lastQuadRef.current = detection.quad;
            const prev = smoothQuadRef.current;
            smoothQuadRef.current = prev
                ? detection.quad.map((p, i) => ({
                    x: prev[i].x + (p.x - prev[i].x) * 0.45,
                    y: prev[i].y + (p.y - prev[i].y) * 0.45,
                }))
                : detection.quad;

            setDetected(true);

            const steady = motion <= AUTO.maxMotion;
            const confident = detection.confidence >= AUTO.minConfidence && detection.support >= AUTO.minSupport;
            const sharp = sharpness >= AUTO.minSharpness;

            if (steady && confident && sharp) {
                stableCountRef.current = Math.min(AUTO.stableFrames, stableCountRef.current + 1);
            } else {
                stableCountRef.current = Math.max(0, stableCountRef.current - 1);
            }
            setStability(stableCountRef.current / AUTO.stableFrames);

            if (!confident) setStatus('Move Closer To The ID');
            else if (!sharp || !steady) setStatus('Hold Steady');
            else setStatus(autoCaptureRef.current ? 'Capturing' : 'Ready. Tap The Shutter');

            if (autoCaptureRef.current && stableCountRef.current >= AUTO.stableFrames && !capturingRef.current) {
                if (captureSideRef.current) captureSideRef.current(detection.quad, frame.width);
            }
        } catch (err) {
            if (String(err && err.message) !== 'disposed') {
                console.warn('[idscan] detection failed:', err && err.message);
            }
        } finally {
            wipe(frame?.data);
            detectBusyRef.current = false;
        }
    }, [targetAspect]);

    useEffect(() => {
        if (!isOpen || phase !== 'camera' || cameraError) return undefined;
        let cancelled = false;
        let timer = null;
        const tick = async () => {
            if (cancelled) return;
            await runDetection();
            if (cancelled) return;
            timer = setTimeout(tick, DETECT_INTERVAL_MS);
        };
        timer = setTimeout(tick, 400);
        return () => {
            cancelled = true;
            if (timer !== null) clearTimeout(timer);
        };
    }, [isOpen, phase, cameraError, runDetection]);

    // Overlay: a card-shaped guide plus the live outline.
    useEffect(() => {
        if (!isOpen || phase !== 'camera' || cameraError) return undefined;
        let raf = null;
        const draw = () => {
            const video = videoRef.current;
            const overlay = overlayRef.current;
            if (video && overlay && video.videoWidth) {
                const rect = video.getBoundingClientRect();
                const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
                const w = Math.max(1, Math.round(rect.width));
                const h = Math.max(1, Math.round(rect.height));
                const pixelWidth = Math.round(w * dpr);
                const pixelHeight = Math.round(h * dpr);
                if (overlay.width !== pixelWidth || overlay.height !== pixelHeight) {
                    overlay.width = pixelWidth;
                    overlay.height = pixelHeight;
                    overlay.style.width = `${w}px`;
                    overlay.style.height = `${h}px`;
                }
                const ctx = overlay.getContext('2d');
                ctx.setTransform(pixelWidth / w, 0, 0, pixelHeight / h, 0, 0);
                ctx.clearRect(0, 0, w, h);

                // Card- or passport-shaped guide clamped vertically inside the viewfinder.
                let guideW = w * 0.82;
                let guideH = guideW / targetAspect;
                const maxGuideH = h * 0.86;
                if (guideH > maxGuideH) {
                    guideH = maxGuideH;
                    guideW = guideH * targetAspect;
                }
                const gx = (w - guideW) / 2;
                const gy = (h - guideH) / 2;
                ctx.strokeStyle = 'rgba(255,255,255,0.30)';
                ctx.lineWidth = 2;
                ctx.setLineDash([10, 8]);
                ctx.strokeRect(gx, gy, guideW, guideH);
                ctx.setLineDash([]);

                const quad = smoothQuadRef.current;
                if (quad) {
                    const vw = video.videoWidth;
                    const vh = video.videoHeight;
                    const s = detectScaleRef.current;
                    const cover = Math.max(w / vw, h / vh);
                    const offX = (w - vw * cover) / 2;
                    const offY = (h - vh * cover) / 2;
                    const pts = quad.map((p) => ({ x: p.x * s * cover + offX, y: p.y * s * cover + offY }));
                    const ready = stableCountRef.current >= AUTO.stableFrames;
                    const accent = '#1054AE';

                    ctx.beginPath();
                    ctx.moveTo(pts[0].x, pts[0].y);
                    for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y);
                    ctx.closePath();
                    ctx.fillStyle = ready ? 'rgba(16, 84, 174,0.14)' : 'rgba(16, 84, 174,0.10)';
                    ctx.fill();
                    ctx.strokeStyle = accent;
                    ctx.lineWidth = ready ? 4 : 3;
                    ctx.lineJoin = 'round';
                    ctx.stroke();
                    for (const p of pts) {
                        ctx.beginPath();
                        ctx.arc(p.x, p.y, ready ? 8 : 6, 0, Math.PI * 2);
                        ctx.fillStyle = accent;
                        ctx.fill();
                    }
                }
            }
            raf = requestAnimationFrame(draw);
        };
        raf = requestAnimationFrame(draw);
        return () => {
            if (raf !== null) cancelAnimationFrame(raf);
        };
    }, [isOpen, phase, cameraError, targetAspect]);

    // ── capture ─────────────────────────────────────────────────────────────

    const paintPreview = useCallback(() => {
        const canvas = previewRef.current;
        const crop = cropRef.current;
        if (!canvas || !crop) return;
        let previewRgba = null;
        let tempCanvas = null;
        try {
            previewRgba = new Uint8ClampedArray(crop.data);
            canvas.width = crop.width;
            canvas.height = crop.height;
            const ctx = canvas.getContext('2d');
            if (side === 'front' && frontOrientationRef.current === 'rotated180' && typeof document !== 'undefined') {
                tempCanvas = document.createElement('canvas');
                tempCanvas.width = crop.width;
                tempCanvas.height = crop.height;
                tempCanvas.getContext('2d').putImageData(
                    new ImageData(previewRgba, crop.width, crop.height), 0, 0,
                );
                wipe(previewRgba);
                previewRgba = null;
                ctx.save();
                ctx.translate(crop.width, crop.height);
                ctx.rotate(Math.PI);
                ctx.drawImage(tempCanvas, 0, 0);
                ctx.restore();
            } else {
                ctx.putImageData(
                    new ImageData(previewRgba, crop.width, crop.height), 0, 0,
                );
            }
        } finally {
            wipe(previewRgba);
            collapseCanvas(tempCanvas);
        }
    }, [side]);

    /**
     * The barcode would not scan. Read the printed face of the front instead
     * (trying both 0 deg and 180 deg orientations under a 15-second bound).
     *
     * Returns a parsed record only when it is worth offering: a read that
     * produced an address and no identity is not an identification, and
     * showing it would invite somebody to accept it. Everything below the bar
     * falls through to the honest "enter by hand".
     */
    const resolveMrzRead = useCallback((result) => {
        if (!result || typeof result !== 'object') return { read: result, isMrz: false };
        if (result.ok && result.meta && result.meta.source === 'mrz') {
            return { read: result, isMrz: true };
        }
        const raw = typeof result.rawText === 'string' ? result.rawText : (typeof result.text === 'string' ? result.text : '');
        if (raw) {
            const mrz = parseMrz(raw);
            if (mrz.ok) return { read: mrz, isMrz: true };
        }
        return { read: result, isMrz: false };
    }, []);

    const readCropForFront = useCallback(async (crop, expectedToken) => {
        if (!crop || !hasFaceReader()) return null;
        const token = expectedToken ?? sessionTokenRef.current;
        let canvas = null;
        let rotated = null;
        let rgbaCopy = null;
        let timedOut = false;
        try {
            canvas = document.createElement('canvas');
            canvas.width = crop.width;
            canvas.height = crop.height;
            rgbaCopy = new Uint8ClampedArray(crop.data);
            canvas.getContext('2d').putImageData(
                new ImageData(rgbaCopy, crop.width, crop.height), 0, 0,
            );
            wipe(rgbaCopy);
            rgbaCopy = null;
            rotated = buildRotated180Canvas(canvas);

            const attempt = (async () => {
                if (timedOut || !canvas || !canvas.width || !canvas.height) return null;
                const firstRaw = await readLicenceFace(canvas);
                if (timedOut || !mountedRef.current || sessionTokenRef.current !== token) return null;
                const first = resolveMrzRead(firstRaw);
                if (first.read && first.read.ok) {
                    return { read: first.read, isMrz: first.isMrz, orientation: 'upright' };
                }
                if (timedOut || !rotated || !rotated.width || !rotated.height) return null;
                const flippedRaw = await readLicenceFace(rotated);
                if (timedOut || !mountedRef.current || sessionTokenRef.current !== token) return null;
                const flipped = resolveMrzRead(flippedRaw);
                if (flipped.read && flipped.read.ok) {
                    return { read: flipped.read, isMrz: flipped.isMrz, orientation: 'rotated180' };
                }
                return { read: flipped.read, isMrz: false, orientation: 'upright' };
            })();

            const outcome = await withTimeout(attempt, FACE_READ_TIMEOUT_MS, () => { timedOut = true; });
            if (!mountedRef.current || sessionTokenRef.current !== token) return null;
            if (outcome && outcome.read && outcome.read.ok) {
                frontOrientationRef.current = outcome.orientation === 'rotated180' ? 'rotated180' : 'upright';
            }
            return outcome;
        } catch (_err) {
            return null;
        } finally {
            timedOut = true;
            wipe(rgbaCopy);
            collapseCanvas(rotated);
            collapseCanvas(canvas);
        }
    }, [resolveMrzRead]);

    const readFrontFace = useCallback(async () => {
        const front = frontCropRef.current;
        if (!front || !hasFaceReader()) return null;
        const cached = frontReadCacheRef.current;
        if (scoreIdScan(cached) >= COMPLETE_ID_SCAN_SCORE || frontReadAttemptedRef.current) {
            return cached?.ok ? cached : null;
        }
        frontReadAttemptedRef.current = true;
        const token = sessionTokenRef.current;
        if (mountedRef.current) setProcessingLabel('Reading Front Of ID...');
        let canvas = null;
        let rotated = null;
        let rgbaCopy = null;
        let timedOut = false;
        try {
            canvas = document.createElement('canvas');
            canvas.width = front.width;
            canvas.height = front.height;
            rgbaCopy = new Uint8ClampedArray(front.data);
            canvas.getContext('2d').putImageData(
                new ImageData(rgbaCopy, front.width, front.height), 0, 0,
            );
            wipe(rgbaCopy);
            rgbaCopy = null;
            rotated = buildRotated180Canvas(canvas);

            const attempt = (async () => {
                if (timedOut || !canvas || !canvas.width || !canvas.height) return null;
                // The initial front used automatic segmentation. A partial
                // read deserves a bounded sparse-text pass on the retained front.
                const first = await readLicenceFace(canvas, { psm: '11' });
                if (timedOut || !mountedRef.current || sessionTokenRef.current !== token) return null;
                if (first && first.ok) return { read: first, orientation: 'upright' };
                if (timedOut || !rotated || !rotated.width || !rotated.height) return null;
                const flipped = await readLicenceFace(rotated);
                if (timedOut || !mountedRef.current || sessionTokenRef.current !== token) return null;
                if (flipped && flipped.ok) return { read: flipped, orientation: 'rotated180' };
                return { read: flipped, orientation: 'upright' };
            })();

            const outcome = await withTimeout(attempt, FACE_READ_TIMEOUT_MS, () => { timedOut = true; });
            if (!mountedRef.current || sessionTokenRef.current !== token) return null;
            const read = outcome && outcome.read ? outcome.read : null;
            if (read?.ok && scoreIdScan(read) > scoreIdScan(cached)) {
                frontOrientationRef.current = outcome.orientation === 'rotated180' ? 'rotated180' : 'upright';
                frontReadCacheRef.current = read;
                frontFieldsRef.current = read.fields || null;
                return read && read.ok ? read : null;
            }
            return cached?.ok ? cached : null;
        } catch (_err) {
            // A failed secondary pass cannot discard previously read fields.
            return cached?.ok ? cached : null;
        } finally {
            timedOut = true;
            wipe(rgbaCopy);
            collapseCanvas(rotated);
            collapseCanvas(canvas);
        }
    }, []);

    /** Decode the barcode (or TD1 back MRZ) from corrected 0 deg, rotated 180 deg, and full frame. */
    const decodeBack = useCallback(async (full, expectedToken) => {
        const crop = cropRef.current;
        if (!crop) return;
        const token = expectedToken ?? sessionTokenRef.current;
        setBusy(true);
        setProcessingLabel('Reading ID Barcode...');
        let canvas = null;
        let rotated = null;
        let fullCanvas = null;
        let cropRgba = null;
        let fullRgba = null;
        let mrzTimedOut = false;
        try {
            canvas = document.createElement('canvas');
            canvas.width = crop.width;
            canvas.height = crop.height;
            cropRgba = new Uint8ClampedArray(crop.data);
            canvas.getContext('2d').putImageData(
                new ImageData(cropRgba, crop.width, crop.height), 0, 0,
            );
            wipe(cropRgba);
            cropRgba = null;
            rotated = buildRotated180Canvas(canvas);

            const candidates = [
                { label: 'corrected', source: canvas },
                { label: 'rotated-180', source: rotated },
            ];

            if (full && full.data && full.width > 0 && full.height > 0) {
                fullCanvas = document.createElement('canvas');
                fullCanvas.width = full.width;
                fullCanvas.height = full.height;
                fullRgba = new Uint8ClampedArray(full.data);
                fullCanvas.getContext('2d').putImageData(
                    new ImageData(fullRgba, full.width, full.height), 0, 0,
                );
                wipe(fullRgba);
                fullRgba = null;
                candidates.push({ label: 'full-frame', source: fullCanvas });
            }

            const result = await decodePdf417FromCandidates(candidates, {
                score: (value) => Math.max(scoreIdScan(parseAamva(value)), scoreIdScan(parseMrz(value))),
                completeScore: COMPLETE_ID_SCAN_SCORE,
            });

            collapseCanvas(fullCanvas);
            fullCanvas = null;

            if (!mountedRef.current || sessionTokenRef.current !== token) return;

            const tryBackMrz = async () => {
                if (!hasFaceReader() || !canvas || !canvas.width || !canvas.height) return null;
                if (mountedRef.current) setProcessingLabel('Reading Back MRZ...');
                const backMrzAttempt = (async () => {
                    if (mrzTimedOut || !canvas || !canvas.width || !canvas.height) return null;
                    const raw0 = await readLicenceFace(canvas, { mrz: true });
                    if (mrzTimedOut || !mountedRef.current || sessionTokenRef.current !== token) return null;
                    const res0 = resolveMrzRead(raw0);
                    if (res0.isMrz && res0.read && res0.read.ok) return res0.read;
                    if (mrzTimedOut || !rotated || !rotated.width || !rotated.height) return null;
                    const raw180 = await readLicenceFace(rotated, { mrz: true });
                    if (mrzTimedOut || !mountedRef.current || sessionTokenRef.current !== token) return null;
                    const res180 = resolveMrzRead(raw180);
                    if (res180.isMrz && res180.read && res180.read.ok) return res180.read;
                    return null;
                })();
                return withTimeout(backMrzAttempt, FACE_READ_TIMEOUT_MS, () => { mrzTimedOut = true; });
            };

            if (!result.ok) {
                const backMrzRead = await tryBackMrz();
                collapseCanvas(rotated);
                collapseCanvas(canvas);
                rotated = null;
                canvas = null;
                if (!mountedRef.current || sessionTokenRef.current !== token) return;
                if (backMrzRead && backMrzRead.ok) {
                    setParsed(backMrzRead);
                    setDecodeState('ok');
                    setCaptured((c) => ({ ...c, back: true }));
                    setPhase('confirm');
                    return;
                }
                const read = await readFrontFace();
                if (!mountedRef.current || sessionTokenRef.current !== token) return;
                if (read) {
                    setParsed(read);
                    setDecodeState('face');
                    setCaptured((c) => ({ ...c, back: true }));
                    setPhase('confirm');
                    return;
                }
                setDecodeState(result.reason === 'unsupported' ? 'unsupported' : 'not-found');
                setCaptured((c) => ({ ...c, back: true }));
                setPhase('confirm');
                return;
            }

            const record = parseAamva(result.value);
            // The payload string is the whole machine-readable record. It is
            // read once, turned into fields, and not kept.
            if (!record.ok) {
                const barcodeMrz = parseMrz(result.value);
                const backMrzRead = barcodeMrz.ok ? barcodeMrz : await tryBackMrz();
                collapseCanvas(rotated);
                collapseCanvas(canvas);
                rotated = null;
                canvas = null;
                if (!mountedRef.current || sessionTokenRef.current !== token) return;
                if (backMrzRead && backMrzRead.ok) {
                    setParsed(backMrzRead);
                    setDecodeState('ok');
                    setCaptured((c) => ({ ...c, back: true }));
                    setPhase('confirm');
                    return;
                }
                const read = await readFrontFace();
                if (!mountedRef.current || sessionTokenRef.current !== token) return;
                if (read) {
                    setParsed(read);
                    setDecodeState('face');
                    setCaptured((c) => ({ ...c, back: true }));
                    setPhase('confirm');
                    return;
                }
                setDecodeState('not-found');
                setCaptured((c) => ({ ...c, back: true }));
                setPhase('confirm');
                return;
            }
            // A partial machine read is not the end of the scan. Keep the
            // barcode authoritative and recover only missing fields from a
            // corroborated front read. No values are guessed.
            let resolved = record;
            if (missingIdScanFields(record.fields).length) {
                const frontRead = await readFrontFace();
                if (!mountedRef.current || sessionTokenRef.current !== token) return;
                resolved = supplementIdScanFromFront(record, frontRead);
            }
            setParsed(resolved);
            setDecodeState('ok');
            setCaptured((c) => ({ ...c, back: true }));
            setPhase('confirm');
        } finally {
            mrzTimedOut = true;
            wipe(cropRgba);
            wipe(fullRgba);
            collapseCanvas(fullCanvas);
            collapseCanvas(rotated);
            collapseCanvas(canvas);
            if (mountedRef.current && sessionTokenRef.current === token) setBusy(false);
        }
    }, [readFrontFace, resolveMrzRead]);

    const captureSide = useCallback(async (detectQuad, detectWidth) => {
        const video = videoRef.current;
        const client = clientRef.current;
        if (!video || !video.videoWidth || video.readyState < 2 || !client || !streamRef.current || pausedRef.current) return;
        if (capturingRef.current) return;
        capturingRef.current = true;

        const token = sessionTokenRef.current;
        let full = null;
        try {
            full = frameFromVideo(video);
        } catch (_err) {
            // Some tablets report dimensions before their first drawable frame.
            // Do not strand the capture lock or stop the live loop.
            setStatus('Hold Steady And Try Again');
        }
        if (!full) {
            capturingRef.current = false;
            stableCountRef.current = 0;
            setStability(0);
            return;
        }
        stopCamera();
        setProcessingLabel('Straightening ID...');
        setPhase('processing');

        let quad = detectQuad && detectWidth ? scaleQuad(detectQuad, full.width / detectWidth) : null;
        if (!quad || !validateQuad(quad, full.width, full.height).ok) {
            quad = fallbackQuad(full.width, full.height, 0.06);
        }

        try {
            const outSize = outputSizeFor(quad, 1800);
            const rect = await client.rectify({
                image: { data: full.data, width: full.width, height: full.height },
                quad,
                outSize,
                filter: 'original',
                quarterTurns: 0,
            });
            const rectData = new Uint8ClampedArray(rect.buffer);
            if (!mountedRef.current || sessionTokenRef.current !== token) {
                wipe(rectData);
                return;
            }

            if (cropRef.current) wipe(cropRef.current.data);
            cropRef.current = {
                data: rectData,
                width: rect.width,
                height: rect.height,
            };

            if (side === 'back') {
                await decodeBack(full, token);
            } else {
                const isPassportMode = idType === 'passport';
                let frontOutcome = null;
                if (hasFaceReader()) {
                    setProcessingLabel(isPassportMode ? 'Reading Passport MRZ...' : 'Checking Front Of ID...');
                    frontOutcome = await readCropForFront(cropRef.current, token);
                    if (!mountedRef.current || sessionTokenRef.current !== token) return;
                    // A failed or timed-out front read must not disable the
                    // existing bounded fallback when the barcode also fails.
                    frontReadAttemptedRef.current = scoreIdScan(frontOutcome?.read) >= COMPLETE_ID_SCAN_SCORE;
                }
                const frontRead = frontOutcome && frontOutcome.read ? frontOutcome.read : null;
                const mrzMatched = Boolean(frontOutcome && frontOutcome.isMrz && frontRead && frontRead.ok);
                const isTd1BackMrz = Boolean(
                    mrzMatched && (frontRead.meta?.format === 'TD1' || frontRead.fields?.id_type === 'id_card'),
                );
                const isPassportFrontOnly = isPassportMode || (
                    mrzMatched && frontRead.fields?.id_type === 'passport' && frontRead.meta?.format !== 'TD1'
                );

                if (isTd1BackMrz) {
                    // TD1 MRZ lives on the back of a travel ID / passport card; never save
                    // the back side as the front portrait photo.
                    frontReadCacheRef.current = null;
                    frontFieldsRef.current = null;
                    setParsed(null);
                    setDecodeState('td1-back-on-front');
                    setCaptured((c) => ({ ...c, front: false }));
                    setPhase('confirm');
                    return;
                }

                if (frontRead && frontRead.ok) {
                    frontReadCacheRef.current = frontRead;
                    frontFieldsRef.current = frontRead.fields || null;
                }

                if (isPassportFrontOnly) {
                    if (frontRead && frontRead.ok) {
                        setParsed(frontRead);
                        setDecodeState(mrzMatched ? 'ok' : 'face');
                    } else {
                        setParsed(null);
                        setDecodeState('not-found');
                    }
                    setCaptured((c) => ({ ...c, front: true }));
                    setPhase('confirm');
                    return;
                }

                setCaptured((c) => ({ ...c, front: true }));
                setPhase('confirm');
            }
        } catch (err) {
            console.warn('[idscan] capture failed:', err && err.message);
            if (mountedRef.current && sessionTokenRef.current === token) {
                capturingRef.current = false;
                // Stop an automatic capture/reopen loop after processing fails.
                autoCaptureRef.current = false;
                setAutoCapture(false);
                setBusy(false);
                setPhase('camera');
            }
        } finally {
            // The source frame has served its purpose; zero-fill on every exit path.
            wipe(full.data);
        }
    }, [side, idType, stopCamera, decodeBack, readCropForFront]);

    useEffect(() => { captureSideRef.current = captureSide; }, [captureSide]);

    useEffect(() => {
        if (phase === 'confirm') paintPreview();
    }, [phase, paintPreview]);

    const retake = useCallback(() => {
        sessionTokenRef.current += 1;
        if (cropRef.current) { wipe(cropRef.current.data); cropRef.current = null; }
        // Retaking the FRONT invalidates the copy held for the fallback; a
        // stale one would be read against a card the operator has replaced.
        if (side === 'front' && frontCropRef.current) {
            wipe(frontCropRef.current.data);
            frontCropRef.current = null;
            frontOrientationRef.current = 'upright';
        }
        if (side === 'front') {
            frontFieldsRef.current = null;
            frontReadCacheRef.current = null;
            frontReadAttemptedRef.current = false;
        }
        collapseCanvas(previewRef.current);
        setParsed(null);
        setDecodeState(null);
        setBusy(false);
        capturingRef.current = false;
        setPhase('camera');
    }, [side]);

    const goToBack = useCallback(() => {
        sessionTokenRef.current += 1;
        // KEEP THE FRONT. If the barcode on the back will not scan - a worn
        // card, which is the normal case - the printed face is the only other
        // place these fields exist, and by then the camera is pointed at the
        // other side. Held in memory only, wiped with everything else when
        // the modal closes.
        if (cropRef.current) {
            frontCropRef.current = {
                data: new Uint8ClampedArray(cropRef.current.data),
                width: cropRef.current.width,
                height: cropRef.current.height,
            };
            wipe(cropRef.current.data);
            cropRef.current = null;
        }
        if (!frontReadCacheRef.current) frontOrientationRef.current = 'upright';
        collapseCanvas(previewRef.current);
        setParsed(null);
        setDecodeState(null);
        setSide('back');
        capturingRef.current = false;
        setPhase('camera');
    }, []);

    const isPassportConfirm = isPassportFront(side, idType, parsed);
    const activeIdType = parsed?.fields?.id_type || idType;

    const finish = useCallback(() => {
        const front = isPassportConfirm ? cropRef.current : frontCropRef.current;
        const { frontImg, portraitPhotoUrl, portraitQuality } = encodeFrontCapture(front, frontOrientationRef.current === 'rotated180', activeIdType);
        const idImages = buildIdImages(frontImg, !isPassportConfirm && cropRef.current ? encodeEphemeralIdCrop(cropRef.current) : null);
        const frontFields = frontFieldsRef.current || (decodeState === 'face' || isPassportConfirm ? parsed?.fields : null);
        destroyImages();
        stopCamera();
        const payload = { fields: parsed ? parsed.fields : {}, meta: parsed ? parsed.meta : {}, source: 'camera', ...(idImages && { idImages }), ...(portraitPhotoUrl && { portraitPhotoUrl }), ...(portraitQuality && { portraitQuality }), ...(frontFields && { frontFields }) };
        onComplete(payload);
        handleClose();
    }, [isPassportConfirm, activeIdType, parsed, decodeState, destroyImages, stopCamera, onComplete, handleClose]);

    if (!isOpen) return null;

    const cfg = side === 'back' && idType === 'id_card'
        ? {
            ...SIDES.back,
            hint: 'Position The Back MRZ Or Barcode Inside The Frame',
            purpose: 'Holds The Back MRZ Code With The Member Details',
        }
        : SIDES[side];
    const age = parsed ? ageOn(parsed.fields.date_of_birth) : null;
    const expired = parsed ? isExpired(parsed.fields.id_expiry) : false;

    /**
     * Rendered into document.body, not in place.
     *
     * This modal is mounted from AddMemberModal, whose own overlay is
     * `fixed inset-0 z-50`. That container is a stacking context, so z-[60]
     * here only ever means "somewhere within 50", and anything outside that
     * context with a higher z-index paints over this modal no matter what
     * number it carries. The same shape of bug hid the receipt scanner's close
     * button behind the World Hub header, where raising the z-index twice
     * changed nothing. Escaping the context is the fix.
     */
    const tree = (
        <div className="fixed inset-0 z-[60] flex items-center justify-center" style={{ zIndex: 100000 }}>
            <div className="absolute inset-0 bg-black/70" onClick={handleClose} />

            <div className="relative bg-[#0A1829] rounded-xl w-full max-w-lg max-h-[92vh] overflow-y-auto border border-[#445E77] shadow-2xl">
                {/* Header */}
                <div className="sticky top-0 bg-[#0A1829] border-b border-[#445E77] p-4 flex items-center justify-between z-10">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 bg-[#0C55C0]/10 rounded-full flex items-center justify-center">
                            <ScanLine className="w-5 h-5 text-[#F2F7FF]" />
                        </div>
                        <div>
                            <h2 className="text-lg font-bold text-[#F2F7FF]">Scan ID</h2>
                            <p className="text-xs text-[#BDD0E2]">
                                {idType === 'passport'
                                    ? (phase === 'confirm' ? 'Review Passport' : 'Passport Photo Page - Step 1 Of 1')
                                    : (phase === 'confirm' && (side === 'back' || isPassportConfirm) ? 'Review' : `${cfg.title} - Step ${side === 'front' ? 1 : 2} Of 2`)}
                            </p>
                        </div>
                    </div>
                    <button onClick={handleClose} className="p-2 hover:bg-[#132A42] rounded-lg" aria-label="Close">
                        <X className="w-5 h-5 text-[#BDD0E2]" />
                    </button>
                </div>

                {/* Privacy banner. Stated where staff and the member can see it. */}
                <div className="mx-4 mt-3 p-2.5 bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-lg flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#F2F7FF] flex-shrink-0 mt-0.5" />
                    <p className="text-xs text-[#BDD0E2]">
                        ID Images Are Never Saved To This Device. Stored Privately In Your Club's Smarter.Poker Database Only.
                    </p>
                </div>

                <div className="p-4 space-y-4">
                    {cameraError && (
                        <div role="alert" className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg space-y-2">
                            <div className="flex items-center gap-2">
                                <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
                                <p className="text-sm font-medium text-[#EF4444]">{cameraError.title}</p>
                            </div>
                            <p className="text-xs text-[#BDD0E2]">{cameraError.body}</p>
                            <div className="flex flex-wrap gap-2 pt-1">
                                {typeof onUseHardwareScanner === 'function' && (
                                    <button
                                        onClick={() => {
                                            handleClose();
                                            onUseHardwareScanner();
                                        }}
                                        className="px-3 py-2 bg-[#0C55C0] text-white rounded-lg text-sm font-medium"
                                    >
                                        Use USB ID Scanner
                                    </button>
                                )}
                                <button onClick={handleTryAgain} disabled={checkingCamera} className="px-3 py-2 bg-[#132A42] text-[#F2F7FF] rounded-lg text-sm disabled:opacity-60">{checkingCamera ? 'Looking For A Camera...' : 'Try Again'}</button>
                                <button onClick={handleEnterByHand} className="px-3 py-2 bg-[#132A42] text-[#BDD0E2] rounded-lg text-sm">Enter By Hand</button>
                            </div>
                        </div>
                    )}

                    {/* Camera */}
                    {!cameraError && (phase === 'camera' || phase === 'processing') && (
                        <>
                            <div className="flex items-center gap-2 text-sm text-[#BDD0E2]">
                                <CreditCard className="w-4 h-4" />
                                <span>{side === 'front' && idType === 'passport' ? 'Position The Passport Photo Page & MRZ Inside The Frame' : cfg.hint}</span>
                            </div>

                            <div className="relative rounded-xl overflow-hidden bg-black aspect-[4/3]">
                                <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
                                <canvas ref={overlayRef} className="absolute top-0 left-0 pointer-events-none" />

                                <div className="absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-2 px-3 py-1.5 bg-black/70 rounded-full">
                                    <span className={`w-2 h-2 rounded-full ${detected ? (stability >= 1 ? 'bg-[#0C55C0]' : 'bg-[#0C55C0]') : 'bg-[#9FB3C8]'}`} />
                                    <span className="text-xs text-[#F2F7FF] font-medium">{status}</span>
                                </div>

                                {phase === 'processing' && (
                                    <div className="absolute inset-0 bg-black/60 flex items-center justify-center">
                                        <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-full bg-[#0A1829]/90 border border-[#445E77]">
                                            <Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" />
                                            <span className="text-sm font-medium text-[#F2F7FF]">{processingLabel}</span>
                                        </div>
                                    </div>
                                )}
                            </div>

                            <div className="flex items-center justify-between gap-3">
                                <div className="flex rounded-full border border-[#445E77] overflow-hidden">
                                    <button onClick={() => { autoCaptureRef.current = true; setAutoCapture(true); }}
                                        className={`px-4 py-2 text-sm font-medium ${autoCapture ? 'bg-[#0C55C0] text-white' : 'text-[#BDD0E2]'}`}>Auto</button>
                                    <button onClick={() => { autoCaptureRef.current = false; setAutoCapture(false); stableCountRef.current = 0; setStability(0); }}
                                        className={`px-4 py-2 text-sm font-medium ${!autoCapture ? 'bg-[#0C55C0] text-white' : 'text-[#BDD0E2]'}`}>Manual</button>
                                </div>
                                <button onClick={() => captureSide(lastQuadRef.current, detectWidthRef.current)}
                                    className="w-16 h-16 rounded-full border-4 border-[#F2F7FF] flex items-center justify-center"
                                    aria-label="Capture">
                                    <span className="w-12 h-12 rounded-full bg-[#F2F7FF]" />
                                </button>
                                <div className="w-[104px] text-right">
                                    <span className="text-xs text-[#9FB3C8]">
                                        {side === 'front' && idType === 'passport' ? 'Reads The Passport MRZ & Photo' : cfg.purpose}
                                    </span>
                                </div>
                            </div>
                        </>
                    )}

                    {/* Confirm */}
                    {phase === 'confirm' && (
                        <>
                            <div className="rounded-xl overflow-hidden bg-black flex justify-center p-2 border border-[#445E77]">
                                <canvas ref={previewRef} className="max-w-full max-h-[34vh] w-auto h-auto rounded" />
                            </div>

                            {side === 'front' && !isPassportConfirm && decodeState === 'td1-back-on-front' && (
                                <div className="p-3 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg space-y-1">
                                    <div className="flex items-center gap-2">
                                        <AlertCircle className="w-4 h-4 text-[#EF4444] flex-shrink-0" />
                                        <p className="text-sm font-medium text-[#EF4444]">
                                            Back Of Travel ID Scanned First
                                        </p>
                                    </div>
                                    <p className="text-xs text-[#BDD0E2]">
                                        The MRZ Code Is On The Back Of This ID. Flip The Card Over And Retake The Photo Front First.
                                    </p>
                                </div>
                            )}

                            {side === 'front' && !isPassportConfirm && decodeState !== 'td1-back-on-front' && (
                                <p className="text-sm text-[#BDD0E2]">
                                    {idType === 'id_card'
                                        ? 'Front Captured. Now Turn The ID Over To Read The Back MRZ Code.'
                                        : 'Front Captured. Now Turn The ID Over To Read The Barcode.'}
                                </p>
                            )}

                            {side === 'back' && busy && (
                                <div className="flex items-center gap-2 text-sm text-[#BDD0E2]">
                                    <Loader2 className="w-4 h-4 animate-spin" /> {processingLabel}
                                </div>
                            )}

                            {(side === 'back' || isPassportConfirm) && !busy && (decodeState === 'ok' || decodeState === 'face') && parsed && (
                                <div className="space-y-3">
                                    {decodeState === 'face' && (
                                        <div className="p-3 bg-[#1054AE]/15 border border-[#1054AE]/40 rounded-lg space-y-1">
                                            <div className="flex items-center gap-2">
                                                <AlertCircle className="w-4 h-4 text-[#F2F7FF] flex-shrink-0" />
                                                <p className="text-sm font-medium text-[#F2F7FF]">
                                                    Read From The Front Of The Card - Check Them Against The Card Before You Continue
                                                </p>
                                            </div>
                                            <p className="text-xs text-[#BDD0E2]">
                                                The Barcode Would Not Scan, So These Details Come From The Printed Side.
                                            </p>
                                        </div>
                                    )}

                                    <div className="bg-[#040D18] rounded-xl p-4 space-y-3 border border-[#1054AE]/30">
                                        <div className="flex items-center gap-2">
                                            <Check className="w-4 h-4 text-[#F2F7FF]" />
                                            <p className="text-sm font-medium text-[#F2F7FF]">
                                                {decodeState === 'face'
                                                    ? 'Details Read From Front Of ID'
                                                    : parsed.meta?.source === 'mrz'
                                                        ? 'Details Read From MRZ'
                                                        : 'Details Read From The ID'}
                                            </p>
                                        </div>
                                        <div className="grid grid-cols-2 gap-2 text-sm">
                                            <Detail label="Name" value={`${parsed.fields.first_name || ''} ${parsed.fields.last_name || ''}`.trim()} span />
                                            {/* Date and age share a row: at 375px a
                                                two-column split wraps the year onto
                                                its own line, which reads as a typo. */}
                                            <Detail
                                                label="Date Of Birth"
                                                span
                                                value={parsed.fields.date_of_birth
                                                    ? `${parsed.fields.date_of_birth}${age == null ? '' : `  (Age ${age})`}`
                                                    : null}
                                            />
                                            <Detail label="ID Number" value={parsed.fields.id_number} />
                                            <Detail
                                                label={parsed.meta?.source === 'mrz' || parsed.fields.id_type === 'passport' ? 'Country' : 'State'}
                                                value={parsed.fields.id_state}
                                            />
                                            <Detail label="Expires" value={parsed.fields.id_expiry} />
                                            <Detail
                                                label="Address"
                                                span
                                                value={[parsed.fields.address_street, parsed.fields.address_city, parsed.fields.address_state, parsed.fields.address_zip]
                                                    .filter(Boolean).join(', ')}
                                            />
                                        </div>
                                        {(missingIdScanFields(parsed.fields).length > 0 || parsed.meta?.frontSupplementedFields?.length > 0) && (
                                            <div className="p-2 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg text-xs text-[#BDD0E2]">
                                                Retake With The Barcode Flat And Well Lit, Or Continue And Enter The Details By Hand.
                                            </div>
                                        )}
                                        {expired && (
                                            <div className="flex items-center gap-2 p-2 bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-lg">
                                                <AlertCircle className="w-4 h-4 text-[#EF4444]" />
                                                <p className="text-xs text-[#EF4444]">This ID Expired On {parsed.fields.id_expiry}</p>
                                            </div>
                                        )}
                                        {age != null && age < 21 && (
                                            <div className="flex items-center gap-2 p-2 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg">
                                                <AlertCircle className="w-4 h-4 text-[#F2F7FF]" />
                                                <p className="text-xs text-[#F2F7FF]">This Member Is {age}. Check Your Venue Age Policy.</p>
                                            </div>
                                        )}
                                        {parsed.meta && parsed.meta.truncatedNames && parsed.meta.truncatedNames.length > 0 && (
                                            <p className="text-xs text-[#9FB3C8]">
                                                The Card Truncates The {parsed.meta.truncatedNames.join(' And ')} Name. Check It Against The Front.
                                            </p>
                                        )}
                                    </div>
                                </div>
                            )}

                            {isPassportConfirm && !busy && decodeState === 'not-found' && (
                                <div className="p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg space-y-1">
                                    <p className="text-sm font-medium text-[#F2F7FF]">Passport MRZ Not Read</p>
                                    <p className="text-xs text-[#BDD0E2]">
                                        Retake With The Bottom MRZ Lines Flat And Well Lit, Or Continue And Enter The Details By Hand.
                                    </p>
                                </div>
                            )}

                            {side === 'back' && !busy && decodeState === 'not-found' && (
                                <div className="p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg space-y-1">
                                    <p className="text-sm font-medium text-[#F2F7FF]">Barcode Not Read</p>
                                    <p className="text-xs text-[#BDD0E2]">
                                        Retake With The Barcode Flat And Well Lit, Or Continue And Enter The Details By Hand.
                                    </p>
                                </div>
                            )}

                            {side === 'back' && !busy && decodeState === 'unsupported' && (
                                <div className="p-3 bg-[#1054AE]/10 border border-[#1054AE]/30 rounded-lg space-y-1">
                                    <p className="text-sm font-medium text-[#F2F7FF]">This Browser Cannot Read ID Barcodes</p>
                                    <p className="text-xs text-[#BDD0E2]">
                                        Safari On iPhone And iPad Has No Barcode Reader. Use An Android Tablet Or Chrome,
                                        Use A Hardware ID Scanner, Or Enter The Details By Hand.
                                    </p>
                                </div>
                            )}
                        </>
                    )}
                </div>

                {/* Footer */}
                {phase === 'confirm' && (
                    <div className="sticky bottom-0 bg-[#0A1829] border-t border-[#445E77] p-4 flex items-center gap-3">
                        <button onClick={retake}
                            className="flex-1 flex items-center justify-center gap-2 py-3 bg-[#132A42] text-[#F2F7FF] rounded-lg text-sm font-medium">
                            <RotateCcw className="w-4 h-4" /> Retake
                        </button>
                        {side === 'front' && !isPassportConfirm ? (
                            decodeState !== 'td1-back-on-front' && (
                                <button onClick={goToBack}
                                    className="flex-1 flex items-center justify-center gap-2 py-3 bg-[#0C55C0] text-white rounded-lg text-sm font-medium">
                                    Scan The Back <ChevronRight className="w-4 h-4" />
                                </button>
                            )
                        ) : (
                            <button onClick={finish} disabled={busy}
                                className="flex-1 flex items-center justify-center gap-2 py-3 bg-[#0C55C0] disabled:bg-[#132A42] text-white rounded-lg text-sm font-medium">
                                <Check className="w-4 h-4" />
                                {decodeState === 'ok' && !parsed?.meta?.frontSupplementedFields?.length && missingIdScanFields(parsed?.fields).length === 0 ? 'Use These Details'
                                    : (decodeState === 'face' || decodeState === 'ok') ? 'Use These Details After Checking'
                                        : 'Continue'}
                            </button>
                        )}
                    </div>
                )}
            </div>
        </div>
    );

    // Rendered in place while there is no document, which only happens under a
    // server render; in the browser the portal is what runs.
    return typeof document === 'undefined' ? tree : createPortal(tree, document.body);
}

function Detail({ label, value, span }) {
    if (!value) return null;
    return (
        <div className={span ? 'col-span-2' : ''}>
            <span className="text-[#9FB3C8]">{label}: </span>
            <span className="text-[#F2F7FF]">{value}</span>
        </div>
    );
}
