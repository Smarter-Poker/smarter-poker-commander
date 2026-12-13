/**
 * A WORN CARD STILL GETS READ.
 *
 * The barcode on the back is the right answer when it scans. It stops
 * scanning on a card that has spent eight years in a wallet, and that card is
 * standing at the desk with its owner. commander-shared's licenceFace facade
 * takes a registered reader for exactly this, and it is registered HERE, in
 * the app, rather than imported there, so the shared package stays
 * dependency-free and only an app that meets worn cards pays for it.
 *
 * The same two deferrals the barcode decoder uses:
 *
 *   1. `{ lazy: true }` means the loader below runs at most once, and only
 *      when a card has actually failed to scan. A room whose cards all read
 *      cleanly never downloads an OCR engine.
 *   2. The loader is a dynamic import, so webpack emits tesseract.js as its
 *      own async chunk. It is not in anybody's initial bundle.
 *
 * The engine is served from /tesseract/<version>/, copied out of the package
 * at build time by scripts/copy-tesseract-assets.mjs and located explicitly.
 * Never a CDN: an ID reader that depends on a third-party host is an ID
 * reader that stops working when that host does, and the room has no other
 * way to take a member's details.
 */
import { registerFaceReader } from '@smarter-poker/commander-shared/lib/idscan/licenceFace.mjs';

/**
 * Must match what scripts/copy-tesseract-assets.mjs writes. A drift here is a
 * 404 for every asset and a fallback that silently never fires, which is how
 * the barcode decoder shipped broken for weeks.
 */
export const TESSERACT_VERSION = '7.0.0';
export const TESSERACT_BASE = `/tesseract/${TESSERACT_VERSION}`;
export const FACE_READER_TIMEOUT_MS = 15000;

/**
 * A licence prints uppercase letters, digits and a small punctuation set.
 * Includes `<` so ICAO TD3/TD1 passport & ID MRZ lines (`P<USA...<<<`) are
 * never stripped even during general face OCR passes.
 */
export const LICENCE_CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz:/-.,'#< ";
/** Dedicated ICAO 9303 MRZ whitelist for `options.mrz === true` passes. */
export const MRZ_CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ<";
const ALLOWED_PSM = new Set(['3', '4', '6', '11']);

let registered = false;
let worker = null;
let generation = 0;

function withTimeout(promise, ms, label) {
    let timer = null;
    const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
            timer = null;
            reject(new Error(label));
        }, ms);
    });
    return Promise.race([
        Promise.resolve(promise).finally(() => {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        }),
        timeout,
    ]);
}

async function createFaceReaderWorker() {
    const gen = ++generation;
    const { createWorker } = await import('tesseract.js');
    const createPromise = createWorker('eng', 1, {
        workerPath: `${TESSERACT_BASE}/worker.min.js`,
        corePath: `${TESSERACT_BASE}/`,
        langPath: `${TESSERACT_BASE}/lang`,
        gzip: true,
        cacheMethod: 'write',
        logger: () => {},
        errorHandler: () => {},
    });
    createPromise.then((created) => {
        if (gen !== generation && created && typeof created.terminate === 'function') {
            created.terminate().catch(() => {});
        }
    }).catch(() => {});

    const created = await withTimeout(
        createPromise,
        FACE_READER_TIMEOUT_MS,
        'Face Reader Startup Timed Out',
    );
    if (gen !== generation) {
        try {
            await created.terminate();
        } catch (_err) {
            // Ignore termination failure on stale worker.
        }
        throw new Error('Face Reader Was Released');
    }

    await withTimeout(
        created.setParameters({
            tessedit_char_whitelist: LICENCE_CHARSET,
            // Automatic page segmentation handles two-column driver's licences
            // with a portrait photo alongside printed fields.
            tessedit_pageseg_mode: '3',
            preserve_interword_spaces: '1',
        }),
        FACE_READER_TIMEOUT_MS,
        'Face Reader Configuration Timed Out',
    );
    if (gen !== generation) {
        try {
            await created.terminate();
        } catch (_err) {
            // Ignore termination failure on stale worker.
        }
        throw new Error('Face Reader Was Released');
    }

    worker = created;
    let activePsm = '3';
    let activeWhitelist = LICENCE_CHARSET;

    return async (source, options = null) => {
        const activeWorker = worker;
        if (!activeWorker) throw new Error('Face Reader Is Not Ready');
        const requestedPsm = options && typeof options.psm === 'string' && ALLOWED_PSM.has(options.psm)
            ? options.psm
            : '3';
        const isMrzPass = Boolean(options && options.mrz === true);
        const requestedWhitelist = isMrzPass ? MRZ_CHARSET : LICENCE_CHARSET;
        try {
            if (requestedPsm !== activePsm || requestedWhitelist !== activeWhitelist) {
                const nextParams = {};
                if (requestedPsm !== activePsm) nextParams.tessedit_pageseg_mode = requestedPsm;
                if (requestedWhitelist !== activeWhitelist) nextParams.tessedit_char_whitelist = requestedWhitelist;
                await withTimeout(
                    activeWorker.setParameters(nextParams),
                    FACE_READER_TIMEOUT_MS,
                    'Face Reader Configuration Timed Out',
                );
                activePsm = requestedPsm;
                activeWhitelist = requestedWhitelist;
            }
            const { data } = await withTimeout(
                activeWorker.recognize(source),
                FACE_READER_TIMEOUT_MS,
                'Face Reader Recognition Timed Out',
            );
            return {
                text: String((data && data.text) || ''),
                confidence: Number.isFinite(data && data.confidence) ? Math.round(data.confidence) : 0,
            };
        } catch (err) {
            if (worker === activeWorker) {
                releaseFaceReader().catch(() => {});
            }
            throw err;
        } finally {
            if (worker === activeWorker && isMrzPass && activeWhitelist !== LICENCE_CHARSET) {
                try {
                    await withTimeout(
                        activeWorker.setParameters({ tessedit_char_whitelist: LICENCE_CHARSET }),
                        FACE_READER_TIMEOUT_MS,
                        'Face Reader Configuration Timed Out',
                    );
                    activeWhitelist = LICENCE_CHARSET;
                } catch (_restoreErr) {
                    if (worker === activeWorker) {
                        releaseFaceReader().catch(() => {});
                    }
                }
            }
        }
    };
}

/** Register once. Safe to call from any entry point that opens ID capture. */
export function installFaceReader() {
    if (registered) return;
    registered = true;

    registerFaceReader(createFaceReaderWorker, { lazy: true });
}

/**
 * Let the engine go.
 *
 * A tesseract worker holds a WebAssembly heap of tens of megabytes. On a
 * tablet that is the difference between a shift's worth of check-ins and a
 * page reload halfway through one. Re-registers the lazy loader so opening
 * Scan ID a second time on the same tablet still has OCR ready on demand.
 */
export async function releaseFaceReader() {
    generation += 1;
    const held = worker;
    worker = null;
    if (registered) {
        registerFaceReader(createFaceReaderWorker, { lazy: true });
    } else {
        registerFaceReader(null);
    }
    if (!held) return;
    try {
        await held.terminate();
    } catch (_err) {
        // Terminating a worker that never started is not a failure.
    }
}

/** Test seam: allow re-registering after resetFaceReaderForTests(). */
export function resetFaceReaderRegistrationForTests() {
    registered = false;
}

installFaceReader();
