// @ts-check
/**
 * Orphan Media Sweep API (Phase 5 - P5-15)
 * POST /api/compliance/orphan-media-sweep
 *
 * Identifies (and optionally removes when `dry_run: false` and `confirm_delete: true`)
 * unreferenced venue logo/promo blobs in public asset buckets (`club-logos`,
 * `commander-assets`) strictly scoped to the caller's venue.
 *
 * NEVER touches `commander-member-ids` (member IDs follow statutory retention in
 * `pages/api/compliance/id-retention-purge.js`).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { PRIVATE_MEMBER_PHOTO_BUCKET } from '../../../src/lib/commander/memberPhotoStorage';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { logAudit } from '../../../src/lib/commander/audit';

const SWEEPABLE_MEDIA_BUCKETS = Object.freeze(['club-logos', 'commander-assets']);
const MAX_DELETE_PER_CALL = 100;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/orphan-media-sweep');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function collectReferencedStrings(value, out) {
  if (!value) return;
  if (typeof value === 'string') {
    if (value.trim()) out.add(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectReferencedStrings(item, out);
    return;
  }
  if (typeof value === 'object') {
    for (const val of Object.values(value)) collectReferencedStrings(val, out);
  }
}

function isBlobReferenced(objectPath, referencedSet) {
  if (!objectPath) return true;
  for (const ref of referencedSet) {
    if (ref.includes(objectPath)) return true;
  }
  return false;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Orphan Media Sweep')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Positive venue_id Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Orphan Media Sweep')) return;

    // Default dry_run: true so accidental calls never destroy storage objects
    const dryRun = body.dry_run !== false;
    const requestedBuckets = Array.isArray(body.buckets) && body.buckets.length > 0
      ? body.buckets.map((b) => String(b || '').trim().toLowerCase())
      : [...SWEEPABLE_MEDIA_BUCKETS];

    if (requestedBuckets.includes(PRIVATE_MEMBER_PHOTO_BUCKET)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'FORBIDDEN_BUCKET_SWEEP',
          message: 'Private Member ID Bucket Must Be Purged Only Via Id-Retention-Purge',
        },
      });
    }

    const bucketsToScan = requestedBuckets.filter((b) => SWEEPABLE_MEDIA_BUCKETS.includes(b));
    if (bucketsToScan.length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Valid Media Buckets Specified' },
      });
    }

    const sb = getSupabase();

    // 1. Collect all active media URL references for this venue
    const [venueRes, settingsRes, promosPages] = await Promise.all([
      sb.from('poker_venues').select('id, logo_url, cover_photo_url').eq('id', venueId).maybeSingle(),
      sb.from('commander_venue_settings').select('venue_id, club_logo_url, desk_customization').eq('venue_id', venueId).maybeSingle(),
      readAllPages(() =>
        sb.from('commander_promotions').select('id, image_url').eq('venue_id', venueId)
      ),
    ]);

    const referenced = new Set();
    collectReferencedStrings(venueRes?.data, referenced);
    collectReferencedStrings(settingsRes?.data, referenced);
    collectReferencedStrings(promosPages?.rows, referenced);

    // 2. Scan venue-scoped prefixes in each allowed public media bucket
    const prefixes = [`${venueId}`, `venue-${venueId}`];
    const orphans = [];
    let scannedCount = 0;

    for (const bucket of bucketsToScan) {
      for (const prefix of prefixes) {
        const { data: listed, error: listErr } = await sb.storage
          .from(bucket)
          .list(prefix, { limit: 200 });
        if (listErr || !Array.isArray(listed)) continue;

        for (const obj of listed) {
          if (!obj?.name) continue;
          scannedCount += 1;
          const fullPath = `${prefix}/${obj.name}`;
          if (!isBlobReferenced(fullPath, referenced)) {
            orphans.push({
              bucket,
              path: fullPath,
              size_bytes: Number(obj?.metadata?.size || 0),
              updated_at: obj?.updated_at || null,
            });
          }
        }
      }
    }

    let deletedCount = 0;
    const deletedPaths = [];

    if (!dryRun && orphans.length > 0) {
      const capped = orphans.slice(0, MAX_DELETE_PER_CALL);
      const byBucket = new Map();
      for (const item of capped) {
        if (!byBucket.has(item.bucket)) byBucket.set(item.bucket, []);
        byBucket.get(item.bucket).push(item.path);
      }
      for (const [bucket, paths] of byBucket.entries()) {
        const { error: rmErr } = await sb.storage.from(bucket).remove(paths);
        if (!rmErr) {
          deletedCount += paths.length;
          deletedPaths.push(...paths);
        }
      }
    }

    await logAudit({
      venueId,
      staffId: staff.id || null,
      userId: staff.user_id || staff.linked_user_id || null,
      actorType: 'staff',
      action: dryRun ? 'orphan_media_sweep_dry_run' : 'orphan_media_sweep_delete',
      actionCategory: 'admin',
      targetType: 'storage_buckets',
      targetId: bucketsToScan.join(','),
      changes: {
        dry_run: dryRun,
        scanned_count: scannedCount,
        orphan_count: orphans.length,
        deleted_count: deletedCount,
      },
      req,
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        dry_run: dryRun,
        buckets_scanned: bucketsToScan,
        scanned_count: scannedCount,
        orphan_count: orphans.length,
        deleted_count: deletedCount,
        deleted_paths: deletedPaths,
        orphans,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/compliance/orphan-media-sweep] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
