// @ts-check
/**
 * Blind Dual-Cashier Shift-Handoff Drawer Count & Variance Attestation API (P4-12)
 * GET  /api/commander/cashier/blind-shift-count?venue_id=...
 *      Returns recent attested `commander_shift_blind_counts` rows.
 *      NEVER queries or exposes live uncounted `expected_total_cents` of an open drawer!
 * POST /api/commander/cashier/blind-shift-count
 *      Requires authenticated outgoing cashier + verified distinct incoming cashier
 *      (enforcing `incoming_staff_id !== outgoing_staff_id` separation of duties),
 *      computes `expected_total_cents` server-side from the active drawer/ledger,
 *      enforces Manager override when `variance_cents !== 0` (or `status: 'flagged'`
 *      when `allow_flagged_escalation === true`), computes SHA-256 `attestation_hash`,
 *      inserts into `commander_shift_blind_counts`, records staff audit, and pulses
 *      `['cashier', 'reports']`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import {
  CASHIER_ROLES,
  CASHIER_VIEW_ROLES,
  MANAGER_ROLES,
  denyUnlessRole,
  hasRole,
} from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { isSameStaffIdentity, resolveApprovingStaff } from '../../../src/lib/commander/dualCustody';
import { openPinGate, sendPinRefusal } from '../../../src/lib/commander/pinGuessBudget';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { businessDateKey, businessDayRange } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { buildCageZReport, openingBankForDay, readSnapshotRows } from '../../../src/lib/commander/cageReport';
import { DRAWER_ROW_COLUMNS, drawerCashNow } from '../../../src/lib/commander/cashierDrawersRead';
import { fireServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';
import { computeChipDenomMatrix } from '../../../src/lib/commander/chipDenomMatrix';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PIN_RE = /^\d{4,6}$/;
const MAX_CENTS = 5_000_000_000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/blind-shift-count');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseNonNegCents(centsVal, usdVal, defaultCents = null) {
  if (centsVal !== undefined && centsVal !== null && centsVal !== '') {
    const n = Number(centsVal);
    if (!Number.isFinite(n) || n < 0 || n > MAX_CENTS) return null;
    return Math.round(n);
  }
  if (usdVal !== undefined && usdVal !== null && usdVal !== '') {
    const d = Number(usdVal);
    if (!Number.isFinite(d) || d < 0 || d * 100 > MAX_CENTS) return null;
    return Math.round((d + Number.EPSILON) * 100);
  }
  return defaultCents;
}

function sanitizeChipRackBreakdown(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    const safeKey = String(k).trim().slice(0, 32);
    const num = Number(v);
    if (safeKey && Number.isFinite(num) && num >= 0 && num <= 10_000_000) {
      clean[safeKey] = Math.round(num);
    }
  }
  return clean;
}

export function computeBlindShiftAttestationHash(payload) {
  const canonical = JSON.stringify({
    venue_id: Number(payload.venue_id),
    drawer_id: payload.drawer_id ? String(payload.drawer_id) : null,
    business_date: String(payload.business_date),
    outgoing_staff_id: String(payload.outgoing_staff_id),
    incoming_staff_id: String(payload.incoming_staff_id),
    manager_override_staff_id: payload.manager_override_staff_id ? String(payload.manager_override_staff_id) : null,
    blind_cash_cents: Number(payload.blind_cash_cents),
    blind_chips_cents: Number(payload.blind_chips_cents),
    blind_total_cents: Number(payload.blind_total_cents),
    expected_total_cents: Number(payload.expected_total_cents),
    variance_cents: Number(payload.variance_cents),
    status: String(payload.status),
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

async function verifyStaffByPin(sb, res, { venueId, initiatorStaff, rawPin, requiredRoles, roleLabel }) {
  const cleanPin = String(rawPin || '').trim();
  if (!PIN_RE.test(cleanPin)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PIN_FORMAT',
      message: `Enter A Valid 4-6 Digit ${roleLabel} PIN`,
    };
  }

  let gate = { refusal: null, fail: async () => null };
  if (typeof sb?.rpc === 'function' && (initiatorStaff?.id || initiatorStaff?.user_id)) {
    gate = await openPinGate(sb, {
      staff: initiatorStaff,
      venueId,
      tag: 'cashier/blind-shift-count',
    });
    if (gate.refusal) {
      sendPinRefusal(res, gate.refusal);
      return { answered: true };
    }
  }

  const { data: pinStaffId, error: rpcErr } = await sb.rpc('fn_verify_staff_pin', {
    p_venue_id: String(venueId),
    p_pin: cleanPin,
  });
  if (rpcErr) {
    console.warn('[cashier/blind-shift-count] PIN RPC error:', rpcErr.message || rpcErr);
    return {
      ok: false,
      status: 503,
      code: 'PIN_VERIFY_UNAVAILABLE',
      message: `Unable To Verify ${roleLabel} PIN`,
    };
  }
  if (!pinStaffId) {
    const down = await gate.fail();
    if (down) {
      sendPinRefusal(res, down);
      return { answered: true };
    }
    return {
      ok: false,
      status: 403,
      code: 'INVALID_PIN',
      message: `Invalid ${roleLabel} PIN`,
    };
  }

  const { data: staffRow, error: staffErr } = await sb
    .from('commander_staff')
    .select('id, venue_id, role, is_active, display_name, user_id, linked_user_id')
    .eq('id', pinStaffId)
    .eq('is_active', true)
    .maybeSingle();

  if (staffErr) {
    console.warn('[cashier/blind-shift-count] staff lookup error:', staffErr.message || staffErr);
    return {
      ok: false,
      status: 503,
      code: 'STAFF_VERIFY_UNAVAILABLE',
      message: `Unable To Verify ${roleLabel} Record`,
    };
  }

  if (!staffRow || String(staffRow.venue_id) !== String(venueId) || !hasRole(staffRow, requiredRoles)) {
    const down = await gate.fail();
    if (down) {
      sendPinRefusal(res, down);
      return { answered: true };
    }
    return {
      ok: false,
      status: 403,
      code: 'INSUFFICIENT_ROLE',
      message: `${roleLabel} Must Hold An Active Authorized Role At This Venue`,
    };
  }

  return { ok: true, staff: staffRow };
}

async function computeServerExpectedDrawerCents(sb, { venueId, drawerId, todayKey, dayRange }) {
  if (drawerId) {
    const { data: drawer, error: drawerErr } = await sb
      .from('commander_cashier_drawers')
      .select('*')
      .eq('id', drawerId)
      .eq('venue_id', venueId)
      .maybeSingle();
    if (drawerErr) throw drawerErr;
    if (!drawer) {
      return { notFound: true, expectedCents: 0 };
    }
    if (drawer.expected_total_cents !== undefined && drawer.expected_total_cents !== null) {
      return { notFound: false, expectedCents: Math.round(Number(drawer.expected_total_cents) || 0) };
    }
    if (drawer.status === 'closed' && drawer.expected_cash !== null && drawer.expected_cash !== undefined) {
      return { notFound: false, expectedCents: Math.round((Number(drawer.expected_cash) || 0) * 100) };
    }
    const { expected } = await drawerCashNow(sb, drawer);
    return { notFound: false, expectedCents: Math.round((Number(expected) || 0) * 100) };
  }

  const [txRows, settingsRes] = await Promise.all([
    readSnapshotRows(() =>
      sb
        .from('commander_cash_transactions')
        .select(DRAWER_ROW_COLUMNS)
        .eq('venue_id', venueId)
        .gte('created_at', dayRange.start)
        .lt('created_at', dayRange.end),
    ),
    sb
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle(),
  ]);
  if (settingsRes?.error) throw settingsRes.error;
  const bank = openingBankForDay(settingsRes?.data, todayKey);
  const expectedUsd = buildCageZReport(txRows || [], bank ?? 0).expected_cash_drawer;
  return { notFound: false, expectedCents: Math.round((Number(expectedUsd) || 0) * 100) };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const outgoingStaff = await guardStaff(req, res);
    if (!outgoingStaff) return;

    const rawVenueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) ?? outgoingStaff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, outgoingStaff, { venue_id: venueId }, 'Blind Shift Count')) return;

    const sb = getSupabase();

    if (req.method === 'GET') {
      if (denyUnlessRole(res, outgoingStaff, CASHIER_VIEW_ROLES, 'Blind Shift Counts')) return;

      const limit = Math.max(1, Math.min(100, Math.trunc(Number(req.query?.limit) || 25)));
      const { data: rows, error } = await sb
        .from('commander_shift_blind_counts')
        .select('id, venue_id, drawer_id, business_date, outgoing_staff_id, outgoing_staff_name, incoming_staff_id, incoming_staff_name, manager_override_staff_id, manager_override_name, blind_cash_cents, blind_chips_cents, blind_total_cents, expected_total_cents, variance_cents, chip_rack_breakdown, notes, attestation_hash, status, created_at')
        .eq('venue_id', venueId)
        .in('status', ['attested', 'flagged'])
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error) throw error;

      // Strictly return completed attested/flagged rows ONLY; never query or expose
      // uncounted live open-drawer expected_total_cents before blind count submission!
      const counts = (Array.isArray(rows) ? rows : []).map((r) => ({
        ...r,
        blind_total_usd: Math.round(Number(r.blind_total_cents) || 0) / 100,
        expected_total_usd: Math.round(Number(r.expected_total_cents) || 0) / 100,
        variance_usd: Math.round(Number(r.variance_cents) || 0) / 100,
      }));

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          counts,
        },
      });
    }

    // POST: Blind Dual-Cashier Shift-Handoff Count
    if (denyUnlessRole(res, outgoingStaff, CASHIER_ROLES, 'Blind Shift Count')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};

    let denominationMatrix = null;
    if (body.denomination_breakdown !== undefined && body.denomination_breakdown !== null) {
      const computed = computeChipDenomMatrix(body.denomination_breakdown);
      if (!computed.ok) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_DENOMINATION_BREAKDOWN',
            message: computed.errors[0] || 'Invalid Denomination Breakdown',
          },
        });
      }
      denominationMatrix = computed;
    }

    const blindCashCents = parseNonNegCents(
      body.blind_cash_cents,
      body.blind_cash_usd,
      denominationMatrix ? denominationMatrix.bills_total_cents : null,
    );
    const blindChipsCents = parseNonNegCents(
      body.blind_chips_cents,
      body.blind_chips_usd,
      denominationMatrix ? denominationMatrix.chips_total_cents : 0,
    );

    if (blindCashCents === null || blindChipsCents === null) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_BLIND_AMOUNTS',
          message: 'Valid Non-Negative Blind Cash And Chip Counts Are Required',
        },
      });
    }

    if (
      denominationMatrix
      && (blindCashCents !== denominationMatrix.bills_total_cents
        || blindChipsCents !== denominationMatrix.chips_total_cents)
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'DENOMINATION_TOTAL_MISMATCH',
          message: 'Denomination Breakdown Totals Must Match Submitted Cash And Chip Amounts',
        },
      });
    }

    const rawDrawerId = body.drawer_id ? String(body.drawer_id).trim() : null;
    if (rawDrawerId && !UUID_RE.test(rawDrawerId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DRAWER_ID', message: 'drawer_id Must Be A Valid UUID' },
      });
    }

    // Verify Incoming Cashier via resolveApprovingStaff (session override) OR incoming_pin
    let incomingStaff = null;
    const rawIncomingSession =
      body.incoming_staff_session
      || body.override_staff_session
      || req.headers?.['x-incoming-staff-session']
      || req.headers?.['x-staff-override']
      || null;

    if (rawIncomingSession) {
      const resolvedIncoming = await resolveApprovingStaff(
        {
          headers: { 'x-staff-override': rawIncomingSession },
          body: {},
        },
        outgoingStaff,
      );
      if (resolvedIncoming.error) {
        return res.status(resolvedIncoming.error.status).json({
          success: false,
          error: { code: 'INCOMING_CASHIER_INVALID', message: resolvedIncoming.error.message },
        });
      }
      incomingStaff = resolvedIncoming.staff;
    } else if (body.incoming_pin) {
      const pinRes = await verifyStaffByPin(sb, res, {
        venueId,
        initiatorStaff: outgoingStaff,
        rawPin: body.incoming_pin,
        requiredRoles: CASHIER_ROLES,
        roleLabel: 'Incoming Cashier',
      });
      if (pinRes.answered) return;
      if (!pinRes.ok) {
        return res.status(pinRes.status).json({
          success: false,
          error: { code: pinRes.code, message: pinRes.message },
        });
      }
      incomingStaff = pinRes.staff;
    } else {
      return res.status(403).json({
        success: false,
        error: {
          code: 'INCOMING_CASHIER_REQUIRED',
          message: 'Incoming Cashier PIN Or Verified Override Session Is Required',
        },
      });
    }

    if (!hasRole(incomingStaff, CASHIER_ROLES)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'INCOMING_ROLE_FORBIDDEN',
          message: 'Incoming Staff Member Must Hold An Active Cashier Or Supervisor Role',
        },
      });
    }

    // Strict Separation of Duties: Outgoing Cashier !== Incoming Cashier
    if (
      !incomingStaff?.id
      || !outgoingStaff?.id
      || String(incomingStaff.id).trim().toLowerCase() === String(outgoingStaff.id).trim().toLowerCase()
      || isSameStaffIdentity(outgoingStaff, incomingStaff)
    ) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'SEPARATION_OF_DUTIES_VIOLATION',
          message: 'Incoming Cashier Must Be A Distinct Person From Outgoing Cashier',
        },
      });
    }

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
    const dayRange = businessDayRange(todayKey, timeZone, rolloverHour);

    const expectedCheck = await computeServerExpectedDrawerCents(sb, {
      venueId,
      drawerId: rawDrawerId,
      todayKey,
      dayRange,
    });
    if (expectedCheck.notFound) {
      return res.status(404).json({
        success: false,
        error: { code: 'DRAWER_NOT_FOUND', message: 'Drawer Not Found At This Venue' },
      });
    }

    const blindTotalCents = blindCashCents + blindChipsCents;
    const expectedTotalCents = expectedCheck.expectedCents;
    const varianceCents = blindTotalCents - expectedTotalCents;

    let managerOverrideStaffId = null;
    let managerOverrideName = null;
    let status = 'attested';

    if (varianceCents !== 0) {
      const rawManagerSession =
        body.manager_override_session
        || req.headers?.['x-manager-override-session']
        || req.headers?.['x-second-staff-session']
        || null;
      const rawManagerPin = body.manager_pin || req.headers?.['x-manager-pin'] || null;

      let verifiedManager = null;
      if (rawManagerSession) {
        const resolvedMgr = await resolveApprovingStaff(
          {
            headers: { 'x-staff-override': rawManagerSession },
            body: {},
          },
          outgoingStaff,
        );
        if (resolvedMgr.error) {
          return res.status(resolvedMgr.error.status).json({
            success: false,
            error: { code: 'MANAGER_OVERRIDE_INVALID', message: resolvedMgr.error.message },
          });
        }
        if (!hasRole(resolvedMgr.staff, MANAGER_ROLES)) {
          return res.status(403).json({
            success: false,
            error: {
              code: 'MANAGER_ROLE_REQUIRED',
              message: 'Variance Override Requires An Active Manager Or Owner',
            },
          });
        }
        verifiedManager = resolvedMgr.staff;
      } else if (rawManagerPin) {
        const mgrPinRes = await verifyStaffByPin(sb, res, {
          venueId,
          initiatorStaff: outgoingStaff,
          rawPin: rawManagerPin,
          requiredRoles: MANAGER_ROLES,
          roleLabel: 'Manager Override',
        });
        if (mgrPinRes.answered) return;
        if (!mgrPinRes.ok) {
          return res.status(mgrPinRes.status).json({
            success: false,
            error: { code: mgrPinRes.code, message: mgrPinRes.message },
          });
        }
        verifiedManager = mgrPinRes.staff;
      }

      if (verifiedManager) {
        managerOverrideStaffId = verifiedManager.id;
        managerOverrideName = verifiedManager.display_name || verifiedManager.name || 'Manager';
        status = 'attested';
      } else if (body.allow_flagged_escalation === true) {
        status = 'flagged';
      } else {
        // Blind count integrity: announce that a mismatch exists without revealing expected_total_cents!
        return res.status(409).json({
          success: false,
          error: {
            code: 'VARIANCE_MANAGER_OVERRIDE_REQUIRED',
            message: 'Blind Count Does Not Match Expected Balance. Recount, Provide Manager Override PIN, Or Escalate As Flagged.',
          },
          data: {
            variance_detected: true,
            requires_manager_override: true,
          },
        });
      }
    }

    const outgoingName = String(outgoingStaff.display_name || outgoingStaff.name || 'Outgoing Cashier').trim();
    const incomingName = String(incomingStaff.display_name || incomingStaff.name || 'Incoming Cashier').trim();
    const cleanNotes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : null;
    const baseChipRackBreakdown = sanitizeChipRackBreakdown(body.chip_rack_breakdown);
    const chipRackBreakdown = denominationMatrix
      ? {
          ...baseChipRackBreakdown,
          denomination_matrix: {
            chips: denominationMatrix.chips,
            bills: denominationMatrix.bills,
            chips_total_cents: denominationMatrix.chips_total_cents,
            bills_total_cents: denominationMatrix.bills_total_cents,
            grand_total_cents: denominationMatrix.grand_total_cents,
            variance_by_denomination: denominationMatrix.variance_by_denomination,
            has_denomination_variance: denominationMatrix.has_denomination_variance,
            hidden_offset_variance: denominationMatrix.hidden_offset_variance,
          },
        }
      : baseChipRackBreakdown;

    const attestationHash = computeBlindShiftAttestationHash({
      venue_id: venueId,
      drawer_id: rawDrawerId,
      business_date: todayKey,
      outgoing_staff_id: outgoingStaff.id,
      incoming_staff_id: incomingStaff.id,
      manager_override_staff_id: managerOverrideStaffId,
      blind_cash_cents: blindCashCents,
      blind_chips_cents: blindChipsCents,
      blind_total_cents: blindTotalCents,
      expected_total_cents: expectedTotalCents,
      variance_cents: varianceCents,
      status,
    });

    const insertRow = {
      venue_id: venueId,
      drawer_id: rawDrawerId,
      business_date: todayKey,
      outgoing_staff_id: outgoingStaff.id,
      outgoing_staff_name: outgoingName,
      incoming_staff_id: incomingStaff.id,
      incoming_staff_name: incomingName,
      manager_override_staff_id: managerOverrideStaffId,
      manager_override_name: managerOverrideName,
      blind_cash_cents: blindCashCents,
      blind_chips_cents: blindChipsCents,
      blind_total_cents: blindTotalCents,
      expected_total_cents: expectedTotalCents,
      variance_cents: varianceCents,
      chip_rack_breakdown: chipRackBreakdown,
      notes: cleanNotes || null,
      attestation_hash: attestationHash,
      status,
    };

    const { data: created, error: insErr } = await sb
      .from('commander_shift_blind_counts')
      .insert(insertRow)
      .select()
      .maybeSingle();

    if (insErr) throw insErr;

    await recordStaffAction({
      staff: { ...outgoingStaff, venue_id: venueId },
      req,
      category: 'cashier',
      action: 'blind_shift_count_attested',
      targetType: 'commander_shift_blind_counts',
      targetId: created?.id || attestationHash.slice(0, 16),
      targetName: `${outgoingName} To ${incomingName}`,
      changes: {
        business_date: todayKey,
        drawer_id: rawDrawerId,
        blind_total_cents: blindTotalCents,
        expected_total_cents: expectedTotalCents,
        variance_cents: varianceCents,
        status,
        incoming_staff_id: incomingStaff.id,
        manager_override_staff_id: managerOverrideStaffId,
      },
      message: `Blind Dual-Cashier Shift Count Recorded (${outgoingName} To ${incomingName}, Status: ${status.toUpperCase()})`,
    });

    await fireServerVenuePulse(venueId, ['cashier', 'reports']);

    return res.status(201).json({
      success: true,
      data: {
        ...(created || insertRow),
        blind_total_usd: Math.round(blindTotalCents) / 100,
        expected_total_usd: Math.round(expectedTotalCents) / 100,
        variance_usd: Math.round(varianceCents) / 100,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[cashier/blind-shift-count] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
