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
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import {
  evaluateMemberExclusionRecord,
  getExcludedPlayerIdsForVenue,
} from '../../../src/lib/commander/selfExclusionGuard';
import { extractRevokedQrCodesFromMember } from '../../../src/lib/commander/memberQrLookup';
import { isPendingKioskMembership } from '../../../src/lib/commander/kioskMembership';
import { readGraceHours } from '../../../src/lib/commander/membershipLifecycle';

const OFFLINE_CACHE_MAX_MEMBERS = 50000;
const MEMBER_OFFLINE_SELECT =
  'id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, membership_active, membership_expires, earned_tier, earned_tier_label, earned_tier_color, qr_code, card_version, previous_qr_codes, notes, user_id, time_balance_minutes, comp_balance';
const MEMBER_OFFLINE_SELECT_LEGACY =
  'id, venue_id, first_name, last_name, member_number, membership_tier, membership_status, membership_active, qr_code, notes, user_id, time_balance_minutes, comp_balance';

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

    const sb = getSupabase();
    let membersPage;
    let excludedIds;
    try {
      const readMembers = async () => {
        try {
          return await readAllPages(
            () => sb
              .from('commander_members')
              .select(MEMBER_OFFLINE_SELECT)
              .eq('venue_id', effectiveVenueId),
            { maxRows: OFFLINE_CACHE_MAX_MEMBERS }
          );
        } catch (err) {
          if (String(err?.code || '') === '42703') {
            return await readAllPages(
              () => sb
                .from('commander_members')
                .select(MEMBER_OFFLINE_SELECT_LEGACY)
                .eq('venue_id', effectiveVenueId),
              { maxRows: OFFLINE_CACHE_MAX_MEMBERS }
            );
          }
          throw err;
        }
      };

      [membersPage, excludedIds] = await Promise.all([
        readMembers(),
        getExcludedPlayerIdsForVenue(sb, effectiveVenueId),
      ]);
    } catch (snapErr) {
      console.error('[members/offline-cache] Snapshot build failed (fail-closed):', snapErr?.message || snapErr);
      return res.status(503).json({
        success: false,
        error: 'Could Not Build Offline Verification Snapshot (Fail-Closed)',
      });
    }

    if (membersPage?.truncated) {
      return res.status(503).json({
        success: false,
        code: 'OFFLINE_CACHE_TRUNCATED',
        error: 'Member Roster Exceeds Offline Verification Limit (Fail-Closed)',
      });
    }

    const nowMs = Date.now();
    const excludedIdSet = new Set((excludedIds || []).map(String));

    // Best-effort enrichment for grace window, active holds, and earned-tier priority waitlist.
    let graceMs = 0;
    const activeHoldSet = new Set();
    let priorityByTier = {};
    try {
      const [settingsRes, holdsRes, rulesRes] = await Promise.all([
        sb.from('commander_venue_settings').select('desk_customization').eq('venue_id', effectiveVenueId).maybeSingle(),
        sb.from('commander_membership_holds').select('member_id, ends_at').eq('venue_id', effectiveVenueId).is('ended_early_at', null).gt('ends_at', new Date(nowMs).toISOString()).limit(1000),
        sb.from('commander_venue_reward_rules')
          .select('enabled, gold_priority_waitlist, platinum_priority_waitlist, vip_priority_waitlist, tier5_priority_waitlist')
          .eq('venue_id', effectiveVenueId).maybeSingle(),
      ]);
      graceMs = Math.max(0, readGraceHours(settingsRes?.data?.desk_customization)) * 3600 * 1000;
      for (const h of holdsRes?.data || []) if (h?.member_id) activeHoldSet.add(String(h.member_id));
      const r = rulesRes?.data;
      if (r?.enabled) {
        priorityByTier = {
          Gold: Boolean(r.gold_priority_waitlist),
          Platinum: Boolean(r.platinum_priority_waitlist),
          VIP: Boolean(r.vip_priority_waitlist),
          Tier5: Boolean(r.tier5_priority_waitlist),
        };
      }
    } catch { /* non-fatal on legacy mocks */ }

    const entries = (membersPage?.rows || [])
      .filter((m) => !(
        String(m.notes || '').includes('[LAWFUL-ERASURE-TOMBSTONE:') ||
        (String(m.first_name || '') === 'REDACTED' && String(m.last_name || '') === 'ERASURE')
      ))
      .map((m) => {
        const status = String(m.membership_status || 'active').toLowerCase();
        const noteExcluded = evaluateMemberExclusionRecord({ member: m, nowMs }).excluded;
        const dbExcluded =
          excludedIdSet.has(String(m.id)) ||
          (m.user_id && excludedIdSet.has(String(m.user_id)));
        const expMs = m.membership_expires ? Date.parse(m.membership_expires) : NaN;
        const inGracePeriod = status === 'active' && Number.isFinite(expMs) && expMs <= nowMs && graceMs > 0 && expMs + graceMs > nowMs;
        const earnedTier = m.earned_tier || null;
        return {
          id: m.id,
          venue_id: m.venue_id,
          first_name: m.first_name || '',
          last_name: m.last_name || '',
          member_number: m.member_number || '',
          membership_tier: m.membership_tier || 'standard',
          membership_status: status,
          membership_expires: m.membership_expires || null,
          in_grace_period: inGracePeriod,
          on_membership_hold: activeHoldSet.has(String(m.id)),
          earned_tier: earnedTier,
          earned_tier_label: m.earned_tier_label || null,
          earned_tier_color: m.earned_tier_color || null,
          priority_waitlist: Boolean(earnedTier && priorityByTier[earnedTier]),
          qr_code: m.qr_code || '',
          card_version: Math.max(1, Number(m.card_version) || 1),
          previous_qr_codes: extractRevokedQrCodesFromMember(m),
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
        truncated: false,
        entries,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[pages/api/members/offline-cache.js]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
