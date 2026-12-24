/**
 * One read of an ID on the M280 flatbed glass (2026-12-22).
 *
 * Add Member, the Members desk and a member's own page all scan IDs on the same
 * glass. The capture, the decode, the side detection and the picture encoding
 * were written out twice, and the member page had none of it. This is the one
 * copy. It does not show, save or log anything: the caller decides that.
 *
 * Pixels are wiped before this returns, whatever happens.
 */
import { parseAamva } from '@smarter-poker/commander-shared/lib/idscan/aamva.mjs';
import { decodePdf417FromCandidates } from '@smarter-poker/commander-shared/lib/idscan/pdf417.mjs';
import { readLicenceFace, hasFaceReader } from '@smarter-poker/commander-shared/lib/idscan/licenceFace.mjs';
import {
  renderM280FrameToCanvases,
  decodeM280FlatbedFrame,
} from '@smarter-poker/commander-shared/lib/idscan/m280Flatbed.mjs';
import {
  encodeEphemeralIdCanvas,
  encodeIdPortraitPhoto,
  assessPortraitImageQuality,
} from '@smarter-poker/commander-shared/lib/idscan/ephemeralIdImage.mjs';

const PORTRAIT_QUALITY_REGION = Object.freeze({ xRatio: 0.03, yRatio: 0.16, wRatio: 0.30, hRatio: 0.66 });

/** Which side of the card a decoded frame shows. A passport card's MRZ is on its back. */
export function flatbedSideOf(decoded) {
  const isMrz = decoded?.mode === 'mrz' || decoded?.meta?.source === 'mrz';
  const isBackMrzIdCard = Boolean(
    (decoded?.detectedSide === 'back' && decoded?.mode === 'mrz')
    || (decoded?.fields?.id_type === 'id_card' && isMrz)
  );
  const isFaceRead = decoded?.via === 'face' || decoded?.mode === 'face';
  const detectedSide = isBackMrzIdCard ? 'back' : (decoded?.detectedSide || (isFaceRead ? 'front' : 'back'));
  const isFront = !isBackMrzIdCard && (detectedSide === 'front' || detectedSide === 'passport' || isFaceRead);
  return { detectedSide, sideKey: isFront ? 'front' : 'back', isMrz };
}

function encodeFrame(rgba, frame, { front, rotated = false, quality = null }) {
  const out = { images: null, portraitPhotoUrl: null, portraitQuality: null };
  if (!rgba || !(frame.width > 0) || !(frame.height > 0)) return out;
  const rendered = renderM280FrameToCanvases(rgba, frame.width, frame.height, frame.info);
  if (!rendered) return out;
  try {
    const canvas = front && rotated && rendered.rotated180Canvas ? rendered.rotated180Canvas : rendered.croppedCanvas;
    const encoded = encodeEphemeralIdCanvas(canvas);
    if (encoded) out.images = { [front ? 'front' : 'back']: encoded };
    if (front) {
      out.portraitPhotoUrl = encodeIdPortraitPhoto(canvas);
      out.portraitQuality = quality || assessPortraitImageQuality(canvas, PORTRAIT_QUALITY_REGION);
    }
  } finally {
    rendered.dispose();
  }
  return out;
}

/**
 * @param {object} flatbed shared flatbed session
 * @param {{ keepUnreadFront?: boolean }} options keepUnreadFront: the barcode
 *   side is already read, so a front the reader cannot make out (glare on the
 *   laminate) is still kept as a photo.
 * @returns {Promise<
 *   { ok: false, reason: 'busy' }
 *   | { ok: false, reason: 'hardware', error: string }
 *   | { ok: false, reason: 'no_id' }
 *   | { ok: true, photoOnly: true, sideKey: 'front', images, portraitPhotoUrl, portraitQuality }
 *   | { ok: true, sideKey, detectedSide, fields, meta, images, portraitPhotoUrl, portraitQuality, authoritative, method }
 * >}
 */
export async function readFlatbedId(flatbed, { keepUnreadFront = false } = {}) {
  let rgba = null;
  try {
    const frame = await flatbed.captureRawFrame();
    if (!frame || !frame.ok) {
      if (frame && !frame.busy && frame.error) return { ok: false, reason: 'hardware', error: frame.error };
      return { ok: false, reason: 'busy' };
    }
    // Copied first: decodeM280FlatbedFrame zeroes frame.rgba when it is done.
    rgba = frame.rgba ? new Uint8ClampedArray(frame.rgba) : null;
    const decoded = await decodeM280FlatbedFrame(frame, {
      decodePdf417FromCandidates,
      parseAamva,
      readLicenceFace,
      hasFaceReader,
    });
    if (!decoded.ok) {
      if (keepUnreadFront) {
        const pictures = encodeFrame(rgba, frame, { front: true });
        if (pictures.images || pictures.portraitPhotoUrl) {
          return { ok: true, photoOnly: true, sideKey: 'front', ...pictures };
        }
      }
      return { ok: false, reason: 'no_id' };
    }
    const { detectedSide, sideKey, isMrz } = flatbedSideOf(decoded);
    const front = sideKey === 'front';
    return {
      ok: true,
      sideKey,
      detectedSide,
      fields: decoded.fields || {},
      meta: decoded.meta || {},
      ...encodeFrame(rgba, frame, {
        front,
        rotated: decoded.orientation === 'rotated180',
        quality: decoded.portraitQuality || null,
      }),
      authoritative: !front || isMrz,
      method: isMrz ? 'mrz' : (front ? 'ocr' : 'barcode'),
    };
  } finally {
    if (rgba) {
      try { rgba.fill(0); } catch (_err) { /* already released */ }
    }
  }
}
