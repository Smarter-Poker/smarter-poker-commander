/**
 * Commander Member QR Scan API
 * POST: Look up a member by QR code, /check-in/<code> URL payload, or member_number.
 * Enforces staff auth, venue_id ownership, and refuses banned/suspended/self-excluded members cleanly.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { noteWrite } from '../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { memberRowFor } from '../../../src/lib/commander/memberPrivacy';
import {
  evaluateMemberExclusionRecord,
  exclusionAppliesToVenue,
  EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
} from '../../../src/lib/commander/selfExclusionGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/scan');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Extract normalized scan token from raw QR code, /check-in/<code> URL, or member number.
 */
export function parseScanPayload(rawInput) {
  if (!rawInput || typeof rawInput !== 'string') return '';
  let val = rawInput.trim();
  if (!val) return '';

  // Support full URLs or relative paths like /check-in/CMD-123-abc or https://.../check-in/CMD-123-abc?foo=bar
  const checkInMatch = val.match(/\/check-in\/([^/?#]+)/i);
  if (checkInMatch && checkInMatch[1]) {
    try {
      val = decodeURIComponent(checkInMatch[1]).trim();
    } catch {
      val = checkInMatch[1].trim();
    }
    return val;
  }

  // Also support ?code=... or ?qr_code=... query params in scanned URLs
  try {
    if (/^https?:\/\//i.test(val)) {
      const u = new URL(val);
      const qCode = u.searchParams.get('code') || u.searchParams.get('qr_code') || u.searchParams.get('member_number');
      if (qCode) return qCode.trim();
    }
  } catch { /* fall through to raw value */ }

  return val;
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const { qr_code, code, venue_id, record_visit = true } = req.body || {};
    const token = parseScanPayload(qr_code || code || '');

    if (!token) {
      return res.status(400).json({ success: false, error: 'QR Code Is Required' });
    }

    // Strict fail-closed venue ownership: staff cannot scan members of another venue
    const effectiveVenueId = venue_id ?? _authResult.venue_id;
    if (!effectiveVenueId) {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }
    if (denyCrossVenue(res, _authResult, { venue_id: effectiveVenueId }, 'Member')) return;

    const cardVenue = /^CMD-(\d+)-/i.exec(token)?.[1];
    if (cardVenue && cardVenue !== String(effectiveVenueId)) {
      return res.status(403).json({ success: false, code: 'CARD_OTHER_VENUE', error: 'This Card Belongs To A Different Club' });
    }

    // 1. Primary lookup by qr_code
    let { data: members, error } = await getSupabase()
      .from('commander_members')
      .select('*')
      .eq('venue_id', effectiveVenueId)
      .eq('qr_code', token)
      .limit(1);

    if (error) {
      console.warn('QR scan error:', error);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

    let member = members?.[0] || null;

    // 2. Fallback lookup by member_number (case-insensitive)
    if (!member && !token.includes('*')) {
      const { data: byNum, error: numErr } = await getSupabase()
        .from('commander_members')
        .select('*')
        .eq('venue_id', effectiveVenueId)
        .ilike('member_number', token.replace(/[%_\\]/g, (c) => '\\' + c))
        .limit(2);
      if (numErr) throw numErr;
      if (byNum?.length > 1) return res.status(409).json({ success: false, error: 'Multiple Cards Match This Number' });
      if (byNum?.length) {
        member = byNum[0];
      }
    }

    // 3. Fallback lookup by member UUID (supports legacy printed cards that encoded member.id)
    if (!member && UUID_RE.test(token)) {
      const { data: byId, error: idErr } = await getSupabase()
        .from('commander_members')
        .select('*')
        .eq('venue_id', effectiveVenueId)
        .eq('id', token)
        .limit(1);
      if (!idErr && byId?.length) {
        member = byId[0];
      }
    }

    if (!member) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }

    // 4. Refuse banned or suspended members cleanly WITHOUT recording a visit
    const status = (member.membership_status || '').toLowerCase();
    if (status === 'banned') {
      return res.status(403).json({
        success: false,
        code: 'MEMBER_BANNED',
        error: 'Member Is Banned From This Venue',
        data: { member: memberRowFor(_authResult, member) },
      });
    }
    if (status === 'suspended') {
      return res.status(403).json({
        success: false,
        code: 'MEMBER_SUSPENDED',
        error: 'Member Account Is Suspended',
        data: { member: memberRowFor(_authResult, member) },
      });
    }

    // 4b. Refuse members marked self_excluded or carrying an active [SELF_EXCLUSION:...] note tag
    const memberLevelVerdict = evaluateMemberExclusionRecord({ member });
    if (memberLevelVerdict.excluded) {
      return res.status(403).json({
        success: false,
        code: 'SELF_EXCLUDED',
        error: 'Member Is Currently Self-Excluded',
        data: { member: memberRowFor(_authResult, member), exclusion: memberLevelVerdict },
      });
    }

    // 5. Refuse actively self-excluded members (fail closed with 503 if lookup errors).
    // Check BOTH member_id and player_id so member-ID-only exclusions are rejected at Step 1 kiosk lookup.
    try {
      const playerIds = [...new Set([member.user_id, member.id].filter(Boolean).map(String))];
      const memberIdStr = member.id ? String(member.id) : null;
      const exclusionQueries = [];
      if (memberIdStr) {
        exclusionQueries.push(
          getSupabase()
            .from('commander_self_exclusions')
            .select('id, member_id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
            .eq('member_id', memberIdStr)
            .is('lifted_at', null)
            .limit(20)
        );
      }
      if (playerIds.length > 0) {
        exclusionQueries.push(
          getSupabase()
            .from('commander_self_exclusions')
            .select('id, member_id, player_id, venue_id, exclusion_type, exclusion_status, scope, reason, expires_at, lifted_at')
            .in('player_id', playerIds)
            .is('lifted_at', null)
            .limit(20)
        );
      }
      if (exclusionQueries.length > 0) {
        const results = await Promise.all(exclusionQueries);
        for (const r of results) {
          if (r?.error) {
            console.error('[members/scan] Self-exclusion query failed:', r.error.message || r.error);
            return res.status(503).json({
              success: false,
              code: 'EXCLUSION_CHECK_UNAVAILABLE',
              error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
            });
          }
        }
        const exclusions = results.flatMap((r) => (Array.isArray(r?.data) ? r.data : []));
        const nowMs = Date.now();
        const activeExclusion = exclusions.find((row) => {
          const scope = String(row?.scope || '').trim().toLowerCase();
          const applies = scope === 'global' || scope === 'all' || exclusionAppliesToVenue(row, effectiveVenueId);
          return applies && evaluateMemberExclusionRecord({ exclusionRow: row, nowMs }).excluded;
        });
        if (activeExclusion) {
          return res.status(403).json({
            success: false,
            code: 'SELF_EXCLUDED',
            error: 'Member Is Currently Self-Excluded',
            data: { member: memberRowFor(_authResult, member), exclusion: activeExclusion },
          });
        }
      }
    } catch (exErr) {
      console.error('[members/scan] Self-exclusion check failed:', exErr?.message || exErr);
      return res.status(503).json({
        success: false,
        code: 'EXCLUSION_CHECK_UNAVAILABLE',
        error: EXCLUSION_CHECK_UNAVAILABLE_MESSAGE,
      });
    }

    const nowIso = new Date().toISOString();
    const nextVisits = (member.total_visits || 0) + 1;

    if (record_visit !== false) {
      noteWrite(await getSupabase()
        .from('commander_members')
        .update({
          last_visit: nowIso,
          total_visits: nextVisits,
          updated_at: nowIso,
        })
        .eq('id', member.id), 'members/scan:commander_members.update');
    }

    return res.status(200).json({
      success: true,
      data: {
        member: memberRowFor(_authResult, record_visit !== false
          ? { ...member, last_visit: nowIso, total_visits: nextVisits }
          : member),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[pages/api/commander/members/scan.js]', err);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
