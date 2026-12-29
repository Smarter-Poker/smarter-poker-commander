// @ts-check
/**
 * Confidential FinCEN SAR (Form 111) 30-Day Case Vault ("No-Tipping-Off" Strict Isolation)
 * & OFAC High-Payout Screening API (Phase 3 - Item #23)
 *
 * GET  /api/commander/compliance/sar-vault?venue_id=X
 * POST /api/commander/compliance/sar-vault
 *   actions:
 *     - `create_case`
 *     - `update_case`
 *     - `record_bsa_tracking`
 *     - `ofac_screen`
 *
 * Statutory Isolation (31 U.S.C. 5318(g)(2)):
 *  - Strictly gated to `SAR_AUTHORIZED_ROLES` (`owner`, `manager`, `admin`) + `denyCrossVenue`.
 *  - NEVER emits rows to public/floor `commander_activity_log` (`recordStaffAction` is intentionally
 *    NOT used here because `commander_activity_log` is visible to frontline floor/brush/cashier staff!).
 *  - Confidential case events are recorded exclusively inside RLS-locked `commander_fincen_sar_cases`
 *    and `commander_system_log` without subject PII leakage.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  SAR_ACTIVITY_CATEGORIES,
  SAR_AUTHORIZED_ROLES,
  SAR_CASE_STATUSES,
  computeSarFilingDeadline,
  isSarAuthorizedStaff,
  screenPayeeAgainstOfacWatchlist,
} from '../../../src/lib/commander/fincenSarAndOfac';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('compliance/sar-vault');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    // 31 U.S.C. 5318(g)(2) strict No-Tipping-Off isolation: reject cashier, floor, dualrate, brush, dealer, security
    if (!isSarAuthorizedStaff(staff) || denyUnlessRole(res, staff, SAR_AUTHORIZED_ROLES, 'Confidential FinCEN SAR Vault')) {
      if (!res.headersSent) {
        return res.status(403).json({
          success: false,
          code: 'SAR_VAULT_CONFIDENTIAL_RESTRICTED',
          error: 'Access Restricted Under Federal 31 U.S.C. 5318(g)(2) SAR Confidentiality Rules',
        });
      }
      return;
    }

    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? staff.venue_id)
      : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();

    if (req.method === 'GET') {
      /** @type {Array<Record<string, any>>} */
      let rows = [];
      try {
        const paged = await readAllPages(() =>
          supabase
            .from('commander_fincen_sar_cases')
            .select('id, venue_id, case_number, member_id, player_id, subject_name, activity_category, suspicious_amount_cents, detected_at, filing_due_at, status, bsa_tracking_id, filed_at, ofac_screening_result, nvr_bookmark_ids, narrative, created_by_staff_id, created_by_name, updated_at, created_at')
            .eq('venue_id', venueId)
        );
        rows = sortRows([...(paged?.rows || [])], [['filing_due_at', 'asc']]);
      } catch {
        return res.status(500).json({ success: false, error: 'Could Not Load Confidential SAR Case Vault' });
      }

      const now = new Date();
      /** @type {Array<Record<string, any>>} */
      const cases = (rows || []).map((/** @type {Record<string, any>} */ c) => {
        const deadline = computeSarFilingDeadline(c.detected_at, { now, status: c.status });
        return {
          ...c,
          days_remaining: deadline.days_remaining,
          due_soon: deadline.due_soon,
          overdue: deadline.overdue,
          urgency: deadline.urgency,
        };
      });

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          summary: {
            total_cases: cases.length,
            open_investigating: cases.filter((c) => c.status === 'investigating' || c.status === 'ready_to_file').length,
            due_soon_count: cases.filter((c) => c.due_soon).length,
            overdue_count: cases.filter((c) => c.overdue).length,
            filed_count: cases.filter((c) => c.status === 'filed').length,
          },
          cases,
        },
      });
    }

    // POST actions
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'create_case').trim().toLowerCase();
    const actorName = staff.display_name || staff.name || 'Compliance Officer';

    if (action === 'ofac_screen') {
      const fullName = String(body.full_name || body.subject_name || '').trim();
      const amountCents = body.amount_cents !== undefined
        ? Math.round(Number(body.amount_cents) || 0)
        : Math.round((Number(body.amount_dollars || 0) || 0) * 100);
      if (amountCents < 0) {
        return res.status(400).json({ success: false, error: 'Payout Amount Cannot Be Negative' });
      }
      const screening = screenPayeeAgainstOfacWatchlist({
        fullName,
        dateOfBirth: body.date_of_birth || null,
        amountCents,
        customWatchlist: Array.isArray(body.custom_watchlist) ? body.custom_watchlist : null,
      });

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          screened_at: new Date().toISOString(),
          ...screening,
        },
      });
    }

    if (action === 'create_case') {
      const subjectName = String(body.subject_name || '').trim().slice(0, 160);
      if (!subjectName) {
        return res.status(400).json({ success: false, error: 'Subject Name Or Description Is Required' });
      }

      const category = String(body.activity_category || 'structuring').trim().toLowerCase();
      if (!SAR_ACTIVITY_CATEGORIES.includes(category)) {
        return res.status(400).json({
          success: false,
          error: `Activity Category Must Be One Of: ${SAR_ACTIVITY_CATEGORIES.join(', ')}`,
        });
      }

      const amountCents = body.suspicious_amount_cents !== undefined
        ? Math.max(0, Math.round(Number(body.suspicious_amount_cents) || 0))
        : Math.max(0, Math.round((Number(body.suspicious_amount_dollars || 0) || 0) * 100));

      let deadline;
      try {
        deadline = computeSarFilingDeadline(body.detected_at || new Date().toISOString());
      } catch {
        return res.status(400).json({ success: false, error: 'Invalid detected_at Timestamp' });
      }

      const caseNumber = String(
        body.case_number || `SAR-${venueId}-${Date.now().toString(36).toUpperCase()}`
      )
        .trim()
        .toUpperCase()
        .slice(0, 48);

      const nvrBookmarks = Array.isArray(body.nvr_bookmark_ids)
        ? body.nvr_bookmark_ids.map((id) => String(id || '').trim()).filter(Boolean).slice(0, 25)
        : [];

      const ofacResult = amountCents >= 1000000
        ? screenPayeeAgainstOfacWatchlist({
            fullName: subjectName,
            dateOfBirth: body.date_of_birth || null,
            amountCents,
          })
        : {};

      const insertPayload = {
        id: crypto.randomUUID(),
        venue_id: venueId,
        case_number: caseNumber,
        member_id: UUID_RE.test(String(body.member_id || '')) ? String(body.member_id) : null,
        player_id: UUID_RE.test(String(body.player_id || '')) ? String(body.player_id) : null,
        subject_name: subjectName,
        activity_category: category,
        suspicious_amount_cents: amountCents,
        detected_at: deadline.detected_at,
        filing_due_at: deadline.filing_due_at,
        status: 'investigating',
        ofac_screening_result: ofacResult,
        nvr_bookmark_ids: nvrBookmarks,
        narrative: String(body.narrative || '').trim().slice(0, 8000),
        created_by_staff_id: staff.id,
        created_by_name: actorName,
      };

      const { data: created, error: insErr } = await supabase
        .from('commander_fincen_sar_cases')
        .insert(insertPayload)
        .select('*')
        .maybeSingle();

      if (insErr) {
        return res.status(500).json({ success: false, error: 'Could Not Create Confidential SAR Case' });
      }

      const { error: sysErr } = await supabase
        .from('commander_system_log')
        .insert({
          venue_id: venueId,
          action: 'sar_vault_case_opened',
          performed_by: staff.id,
          performed_by_name: actorName,
          details: { case_number: caseNumber, activity_category: category },
        });
      if (sysErr) {
        console.warn('[sar-vault] system log warning:', sysErr.message || sysErr);
      }

      return res.status(201).json({
        success: true,
        data: {
          case: {
            ...(created || insertPayload),
            days_remaining: deadline.days_remaining,
            due_soon: deadline.due_soon,
            overdue: deadline.overdue,
          },
        },
      });
    }

    if (action === 'update_case' || action === 'record_bsa_tracking') {
      const caseId = String(body.case_id || body.id || '').trim();
      if (!UUID_RE.test(caseId)) {
        return res.status(400).json({ success: false, error: 'Valid SAR case_id Is Required' });
      }

      const { data: existing, error: exErr } = await supabase
        .from('commander_fincen_sar_cases')
        .select('id, venue_id, case_number, detected_at, status, nvr_bookmark_ids, narrative')
        .eq('venue_id', venueId)
        .eq('id', caseId)
        .maybeSingle();

      if (exErr || !existing) {
        return res.status(404).json({ success: false, error: 'Confidential SAR Case Not Found At Venue' });
      }

      const nowIso = new Date().toISOString();
      /** @type {Record<string, any>} */
      const patch = { updated_at: nowIso };

      if (body.narrative !== undefined) {
        patch.narrative = String(body.narrative || '').trim().slice(0, 8000);
      }
      if (Array.isArray(body.nvr_bookmark_ids)) {
        patch.nvr_bookmark_ids = body.nvr_bookmark_ids
          .map((id) => String(id || '').trim())
          .filter(Boolean)
          .slice(0, 25);
      }
      if (body.status !== undefined) {
        const nextStatus = String(body.status || '').trim().toLowerCase();
        if (!SAR_CASE_STATUSES.includes(nextStatus)) {
          return res.status(400).json({
            success: false,
            error: `SAR Status Must Be One Of: ${SAR_CASE_STATUSES.join(', ')}`,
          });
        }
        patch.status = nextStatus;
        if (nextStatus === 'filed') {
          patch.filed_at = nowIso;
        }
      }
      if (action === 'record_bsa_tracking' || body.bsa_tracking_id !== undefined) {
        const bsaId = String(body.bsa_tracking_id || '').trim().slice(0, 64);
        if (!bsaId || bsaId.length < 6) {
          return res.status(400).json({
            success: false,
            error: 'Valid FinCEN BSA E-Filing Tracking ID (At Least 6 Characters) Is Required',
          });
        }
        patch.bsa_tracking_id = bsaId;
        patch.status = 'filed';
        patch.filed_at = nowIso;
      }

      const { data: updated, error: updErr } = await supabase
        .from('commander_fincen_sar_cases')
        .update(patch)
        .eq('venue_id', venueId)
        .eq('id', caseId)
        .select('*')
        .maybeSingle();

      if (updErr) {
        return res.status(500).json({ success: false, error: 'Could Not Update Confidential SAR Case' });
      }

      return res.status(200).json({ success: true, data: { case: updated } });
    }

    return res.status(400).json({
      success: false,
      error: 'Unsupported SAR Vault Action (Use create_case, update_case, record_bsa_tracking, Or ofac_screen)',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
