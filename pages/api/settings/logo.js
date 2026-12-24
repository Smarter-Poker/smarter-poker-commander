/**
 * Club Logo Upload API
 * POST /api/commander/settings/logo - Upload club logo to Supabase Storage
 * DELETE /api/commander/settings/logo - Remove club logo
 * 
 * Uses base64 JSON body instead of multipart for simplicity.
 * Client sends: { data: "base64string...", filename: "logo.png", contentType: "image/png" }
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { mirrorVenueProfileToSocialPage } from '../../../src/lib/commander/clubAccountLink';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('settings/logo');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Increase body size limit for base64 uploads (5MB file → ~7MB base64)
export const config = {
    api: { bodyParser: { sizeLimit: '8mb' } }
};

const BUCKET = 'club-logos';
// Route audit 2026-12-10 (CMD-G): SVG is no longer accepted. An SVG is a
// document that can carry script, and this bucket is public, so an uploaded
// "logo" opened at its storage address ran whatever it held. Only raster
// types remain, and the bytes must be the type they claim (logoBytesMatchType).
const MIME_TO_EXT = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
};

/** True when the file's first bytes are the signature of the declared type. */
export function logoBytesMatchType(buffer, mime) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;
  const hex = buffer.subarray(0, 12).toString('hex');
  switch (mime) {
    case 'image/png': return hex.startsWith('89504e470d0a1a0a');
    case 'image/jpeg': return hex.startsWith('ffd8ff');
    case 'image/gif': return buffer.subarray(0, 6).toString('latin1') === 'GIF87a' || buffer.subarray(0, 6).toString('latin1') === 'GIF89a';
    case 'image/webp': return buffer.length >= 12 && buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP';
    default: return false;
  }
}

// Ensure bucket exists (idempotent)
async function ensureBucket() {
    try {
        const { data: buckets, error: listErr } = await getSupabase().storage.listBuckets();
        if (listErr) {
            console.warn('Bucket list error:', listErr?.message || listErr);
            return;
        }
        const exists = buckets?.some(b => b.name === BUCKET);
        if (!exists) {
            const { error: createErr } = await getSupabase().storage.createBucket(BUCKET, { public: true });
            if (createErr) console.warn('Bucket create error:', createErr?.message || createErr);
        }
    } catch (err) {
        console.warn('Bucket check error:', err);
    }
}

/**
 * The storage path of this room's own logo file, or null.
 *
 * 2026-12-10 route audit: the old logo was removed by cutting whatever came
 * after `/<bucket>/` out of the saved `club_logo_url`. That URL is a settings
 * field a manager can set to any text, so pointing it at another room's file
 * (`<other venue id>/logo-....png`) made the next upload or delete here remove
 * the other room's logo. Only a path inside this room's own folder, in the
 * exact shape this route writes, is ever removed.
 */
export function ownLogoStoragePath(url, venueId) {
  if (typeof url !== 'string' || venueId === undefined || venueId === null || venueId === '') return null;
  const parts = url.split(`/${BUCKET}/`);
  if (parts.length !== 2) return null;
  const path = parts[1].split(/[?#]/)[0];
  const own = new RegExp(`^${String(venueId).replace(/[^A-Za-z0-9_-]/g, '')}/logo-\\d+\\.[a-z0-9]+$`);
  return own.test(path) ? path : null;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

      if (!['POST', 'DELETE'].includes(req.method)) {
          res.setHeader('Allow', ['POST', 'DELETE']);
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }
      const staff = await guardStaff(req, res);
      if (!staff) return;
      // The club logo is the room's branding on every TV, kiosk and the desk.
      // Owner, manager and the floor supervisors who run the desk may change it;
      // brush, cashier, dealer and security sessions may not (wave-2 QA D-3).
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Changing The Club Logo')) return;

      if (!staff.venue_id) {
          return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
      }

      try {
          // ── DELETE: Remove logo ──────────────────────────────────────
          if (req.method === 'DELETE') {
              const { data: settings, error: fetchErr } = await getSupabase()
                  .from('commander_venue_settings')
                  .select('club_logo_url')
                  .eq('venue_id', staff.venue_id)
                  .maybeSingle();
              if (fetchErr) console.warn('Logo fetch error:', fetchErr?.message || fetchErr);

              if (settings?.club_logo_url) {
                  const ownPath = ownLogoStoragePath(settings.club_logo_url, staff.venue_id);
                  if (ownPath) {
                      const { error: rmErr } = await getSupabase().storage.from(BUCKET).remove([ownPath]);
                      if (rmErr) console.warn('Logo storage delete warning:', rmErr?.message || rmErr);
                  }
              }

              const { error } = await getSupabase()
                  .from('commander_venue_settings')
                  .upsert({
                      venue_id: staff.venue_id,
                      club_logo_url: null,
                      updated_at: new Date().toISOString(),
                      updated_by: staff.id
                  }, { onConflict: 'venue_id' });

              if (error) return res.status(500).json({ success: false, error: 'Internal Server Error' });
              const { error: pvLogoClearErr } = await getSupabase()
                .from('poker_venues')
                .update({ logo_url: null, profile_photo_url: null })
                .eq('id', staff.venue_id);
              if (pvLogoClearErr) console.warn('Logo poker_venues clear warning:', pvLogoClearErr?.message || pvLogoClearErr);
              await mirrorVenueProfileToSocialPage(getSupabase(), staff.venue_id, { avatar_url: null }).catch(() => {});
              await recordStaffAction({
                  staff, req, category: 'settings', action: 'logo_remove',
                  targetType: 'commander_venue_settings', targetId: staff.venue_id, targetName: 'Club Logo',
                  changes: { club_logo_url: null }, message: 'Club Logo Removed',
              });
              return res.status(200).json({ success: true, data: { club_logo_url: null } });
          }

          // ── POST: Upload logo (base64 JSON body) ─────────────────────
          if (req.method === 'POST') {
              const { data: base64Data, contentType } = req.body || {};

              if (!base64Data || !contentType) {
                  return res.status(400).json({ success: false, error: 'Missing Logo Data Or Content Type' });
              }

              // Derive extension strictly from validated MIME type (never trust client filename extension)
              const safeExt = MIME_TO_EXT[String(contentType).toLowerCase()];
              if (!safeExt) {
                  return res.status(400).json({ success: false, error: 'Invalid File Type. Use PNG, JPG, WebP, Or GIF.' });
              }

              // Decode base64 to buffer
              const buffer = Buffer.from(String(base64Data), 'base64');
              if (!logoBytesMatchType(buffer, String(contentType).toLowerCase())) {
                  return res.status(400).json({ success: false, error: 'The File Is Not A PNG, JPG, WebP Or GIF Image.' });
              }

              // Max 5MB
              if (buffer.length > 5 * 1024 * 1024) {
                  return res.status(400).json({ success: false, error: 'File Too Large. Maximum 5MB.' });
              }

              // Ensure bucket exists
              await ensureBucket();

              const storagePath = `${staff.venue_id}/logo-${Date.now()}.${safeExt}`;

              // Delete old logo if exists
              const { data: existingSettings, error: existingErr } = await getSupabase()
                  .from('commander_venue_settings')
                  .select('club_logo_url')
                  .eq('venue_id', staff.venue_id)
                  .maybeSingle();
              if (existingErr) console.warn('Existing logo lookup warning:', existingErr?.message || existingErr);

              if (existingSettings?.club_logo_url) {
                  const ownPath = ownLogoStoragePath(existingSettings.club_logo_url, staff.venue_id);
                  if (ownPath) {
                      const { error: rmErr } = await getSupabase().storage.from(BUCKET).remove([ownPath]);
                      if (rmErr) console.warn('Old logo storage delete warning:', rmErr?.message || rmErr);
                  }
              }

              // Upload
              const { error: uploadError } = await getSupabase().storage
                  .from(BUCKET)
                  .upload(storagePath, buffer, {
                      contentType: String(contentType).toLowerCase(),
                      cacheControl: '3600',
                      upsert: true
                  });

              if (uploadError) {
                  console.warn('Logo upload error:', uploadError);
                  return res.status(500).json({ success: false, error: 'Failed To Upload Logo' });
              }

              // Get public URL
              const { data: publicUrlData } = getSupabase().storage
                  .from(BUCKET)
                  .getPublicUrl(storagePath);

              const logoUrl = publicUrlData.publicUrl;

              // Save URL to settings
              const { error: saveError } = await getSupabase()
                  .from('commander_venue_settings')
                  .upsert({
                      venue_id: staff.venue_id,
                      club_logo_url: logoUrl,
                      updated_at: new Date().toISOString(),
                      updated_by: staff.id
                  }, { onConflict: 'venue_id' });

              if (saveError) {
                  console.warn('Logo settings save error:', saveError);
                  return res.status(500).json({ success: false, error: 'Failed To Save Logo Settings' });
              }

              // Mirror uploaded club logo onto poker_venues so Poker Near Me renders it immediately
              const { error: pvLogoSyncErr } = await getSupabase()
                .from('poker_venues')
                .update({ logo_url: logoUrl, profile_photo_url: logoUrl })
                .eq('id', staff.venue_id);
              if (pvLogoSyncErr) console.warn('Logo poker_venues sync warning:', pvLogoSyncErr?.message || pvLogoSyncErr);
              await mirrorVenueProfileToSocialPage(getSupabase(), staff.venue_id, { avatar_url: logoUrl }).catch(() => {});

              await recordStaffAction({
                  staff, req, category: 'settings', action: 'logo_upload',
                  targetType: 'commander_venue_settings', targetId: staff.venue_id, targetName: 'Club Logo',
                  changes: { club_logo_url: logoUrl }, message: 'Club Logo Replaced',
              });
              const responseBody = {
                  success: true,
                  data: { club_logo_url: logoUrl }
              };
              return res.status(200).json(responseBody);
          }

          res.setHeader('Allow', ['POST', 'DELETE']);
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      } catch (err) {
          console.warn('Logo API error:', err);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
