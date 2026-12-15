/**
 * Freeroll Sponsor Logo Upload API
 * POST /api/commander/freerolls/upload-logo
 *
 * Accepts a JSON body `{ data_url, filename }` containing a base64 PNG, JPEG, or WebP
 * image (max 1.5MB decoded), verifies magic bytes strictly (rejects SVG/HTML/scripts),
 * uploads to Supabase Storage, and returns a safe `https://` public URL.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isSafeLogoUrl } from '../../../src/lib/commander/freerollSecurity';

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '3mb',
    },
  },
};

const MAX_BYTES = Math.floor(1.5 * 1024 * 1024); // 1.5MB decoded
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i;
const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};
const CANDIDATE_BUCKETS = ['commander-assets', 'club-logos', 'public'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('freerolls/upload-logo');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function sendError(res, status, code, message) {
  return res.status(status).json({
    success: false,
    error: { code, message },
  });
}

function magicBytesMatchMime(buffer, mime) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  const hex = buffer.subarray(0, 12).toString('hex');
  if (mime === 'image/png') {
    return hex.startsWith('89504e470d0a1a0a');
  }
  if (mime === 'image/jpeg') {
    return hex.startsWith('ffd8ff');
  }
  if (mime === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
      buffer.subarray(8, 12).toString('latin1') === 'WEBP'
    );
  }
  return false;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return sendError(res, 405, 'METHOD_NOT_ALLOWED', 'POST allowed');
    }

    const guard = await guardStaff(req, res);
    if (!guard) return;
    if (denyUnlessRole(res, guard, SUPERVISOR_ROLES, 'Uploading Freeroll Sponsor Logo')) return;

    const venueId = parseInt(guard.venue_id, 10);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return sendError(res, 403, 'FORBIDDEN', 'Staff Venue Context Required');
    }

    const { data_url } = req.body || {};
    if (typeof data_url !== 'string' || !data_url.trim()) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Valid Base64 Image data_url Required');
    }

    const match = data_url.trim().match(DATA_URL_RE);
    if (!match) {
      return sendError(
        res,
        400,
        'INVALID_IMAGE_TYPE',
        'Only Base64 PNG, JPEG, Or WebP Images Are Supported'
      );
    }

    const mime = match[1].toLowerCase();
    const ext = MIME_TO_EXT[mime];
    if (!ext) {
      return sendError(res, 400, 'INVALID_IMAGE_TYPE', 'Unsupported Image Format');
    }

    const b64Payload = match[2].replace(/\s+/g, '');
    const buffer = Buffer.from(b64Payload, 'base64');
    if (!buffer.length) {
      return sendError(res, 400, 'VALIDATION_ERROR', 'Empty Image Payload');
    }
    if (buffer.length > MAX_BYTES) {
      return sendError(res, 400, 'FILE_TOO_LARGE', 'Sponsor Logo Must Be 1.5MB Or Smaller');
    }
    if (!magicBytesMatchMime(buffer, mime)) {
      return sendError(
        res,
        400,
        'INVALID_IMAGE_BYTES',
        'Uploaded File Bytes Do Not Match Declared PNG, JPEG, Or WebP Format'
      );
    }

    const supabase = getSupabase();
    const storagePath = `freerolls/venue-${venueId}/sponsor-${Date.now()}.${ext}`;
    let uploadedUrl = null;

    for (const bucket of CANDIDATE_BUCKETS) {
      const { error: uploadErr } = await supabase.storage.from(bucket).upload(storagePath, buffer, {
        contentType: mime,
        cacheControl: '3600',
        upsert: false,
      });

      if (uploadErr) {
        console.warn(`[freerolls/upload-logo] upload failed on bucket ${bucket}:`, uploadErr?.message || uploadErr);
        continue;
      }

      const { data: urlData } = supabase.storage.from(bucket).getPublicUrl(storagePath);
      const candidateUrl = String(urlData?.publicUrl || '').trim();
      if (candidateUrl.startsWith('https://') && isSafeLogoUrl(candidateUrl)) {
        uploadedUrl = candidateUrl;
        break;
      }
    }

    if (!uploadedUrl) {
      return sendError(
        res,
        503,
        'STORAGE_UNAVAILABLE',
        'Sponsor Logo Storage Is Temporarily Unavailable'
      );
    }

    return res.status(200).json({
      success: true,
      data: { logo_url: uploadedUrl },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[freerolls/upload-logo] error:', err);
    if (!res.headersSent) return sendError(res, 500, 'SERVER_ERROR', 'Internal Server Error');
  }
}
