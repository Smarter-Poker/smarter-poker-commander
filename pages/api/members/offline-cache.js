/**
 * Brief-Outage Offline QR Verification Snapshot API
 * GET /api/commander/members/offline-cache
 *
 * Returns a compact, strictly venue-scoped lookup table of member QR codes,
 * retired `previous_qr_codes`, card versions, and fail-closed compliance flags
 * (`is_banned`, `is_suspended`, `is_self_excluded`) so the front desk can
 * verify physical cards during a brief Wi-Fi / ISP drop without leaking PII
 * (no ID documents, no addresses, no phone/email) or bypassing bans/exclusions.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { evaluateMemberExclusionRecord, exclusionAppliesToVenue } from '../../../src/lib/commander/selfExclusionGuard';
import { isPendingKioskMembership } from '../../../src/lib/commander/kioskMembership';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/offline-cache');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Offline QR Verification Cache')) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const effectiveVenueId = req.query?.venue_id ?? staff.venue_id;
    if (!effectiveVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: effectiveVenueId }, 'Member')) return;

    const safeVenueId = String(effectiveVenueId).trim().replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeVenueId) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }

    const sb = getSupabase();
    let members = [];
    let exclusions = [];
    let membersTruncated = false;

    try {
      const fetchMembersWithLifecycle = () =>
        readAllPages(
          () => sb
            .from('commander_members')
            .select('id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, membership_active, qr_code, card_version, previous_qr_codes, notes, user_id')
            .eq('venue_id', effectiveVenueId)
            .order('id', { ascending: true }),
          { maxRows: 10000 }
        );

      const fetchExclusionsForVenue = () =>
        readAllPages(
          () => sb
            .from('commander_self_exclusions')
            .select('id, member_id, player_id, venue_id, exclusion_type, exclusion_status, scope, expires_at, lifted_at')
            .is('lifted_at', null)
            .or(`venue_id.eq.${safeVenueId},scope.eq.network,scope.eq.global,scope.eq.all`)
            .order('id', { ascending: true }),
          { maxRows: 50000 }
        );

      let memberRes;
      try {
        [memberRes, { rows: exclusions }] = await Promise.all([
          fetchMembersWithLifecycle(),
          fetchExclusionsForVenue(),
        ]);
      } catch (err) {
        if (String(err?.code || '') === '42703') {
          [memberRes, { rows: exclusions }] = await Promise.all([
            readAllPages(
              () => sb
                .from('commander_members')
                .select('id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, membership_active, qr_code, notes, user_id')
                .eq('venue_id', effectiveVenueId)
                .order('id', { ascending: true }),
              { maxRows: 10000 }
            ),
            fetchExclusionsForVenue(),
          ]);
        } else {
          throw err;
        }
      }
      members = memberRes.rows || [];
      membersTruncated = Boolean(memberRes.truncated);
    } catch {
      return res.status(503).json({
        success: false,
        error: 'Could Not Build Offline Verification Snapshot (Fail-Closed)',
      });
    }

    const nowMs = Date.now();
    const excludedMemberIds = new Set();
    const excludedPlayerIds = new Set();
    for (const row of (exclusions || [])) {
      const scope = String(row?.scope || '').trim().toLowerCase();
      const applies = scope === 'global' || scope === 'all' || exclusionAppliesToVenue(row, effectiveVenueId);
      if (applies && evaluateMemberExclusionRecord({ exclusionRow: row, nowMs }).excluded) {
        if (row.member_id) excludedMemberIds.add(String(row.member_id));
        if (row.player_id) excludedPlayerIds.add(String(row.player_id));
      }
    }

    const entries = (members || [])
      .filter((m) => !(
        String(m.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
        (String(m.first_name || '') === 'REDACTED' && String(m.last_name || '') === 'ERASURE')
      ))
      .map((m) => {
        const status = String(m.membership_status || 'active').toLowerCase();
        const noteExcluded = evaluateMemberExclusionRecord({ member: m }).excluded;
        const dbExcluded =
          excludedMemberIds.has(String(m.id)) ||
          (m.user_id && excludedPlayerIds.has(String(m.user_id))) ||
          excludedPlayerIds.has(String(m.id));
        const noteRevoked = [...String(m.notes || '').matchAll(/\[REVOKED_QR:([^\]]+)\]/gi)]
          .map((match) => String(match[1] || '').trim().toUpperCase())
          .filter(Boolean);
        const colRevoked = Array.isArray(m.previous_qr_codes)
          ? m.previous_qr_codes.map((c) => String(c || '').trim().toUpperCase()).filter(Boolean)
          : [];
        const previousQrCodes = [...new Set([...colRevoked, ...noteRevoked])];
        return {
          id: m.id,
          venue_id: m.venue_id,
          first_name: m.first_name || '',
          last_name: m.last_name || '',
          member_number: m.member_number || '',
          membership_tier: m.membership_tier || 'standard',
          membership_status: status,
          qr_code: m.qr_code || '',
          card_version: Math.max(1, Number(m.card_version) || 1),
          previous_qr_codes: previousQrCodes,
          is_banned: status === 'banned',
          is_suspended: status === 'suspended',
          is_self_excluded: Boolean(noteExcluded || dbExcluded),
          is_payment_required: isPendingKioskMembership(m),
        };
      });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: effectiveVenueId,
        generated_at: new Date().toISOString(),
        ttl_ms: 15 * 60 * 1000,
        truncated: membersTruncated,
        entries,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/members/offline-cache.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
