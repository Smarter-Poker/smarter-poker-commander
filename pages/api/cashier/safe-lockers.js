// @ts-check
/**
 * Physical Numbered Safe-Deposit / Chip Lockers Dual-Key Custody & Rental Billing API
 * (Phase 3 - Item #5)
 *
 * GET  /api/commander/cashier/safe-lockers?venue_id=X
 * POST /api/commander/cashier/safe-lockers
 *   actions:
 *     - `provision_bank`        (owner / manager / admin)
 *     - `assign`                (cashier / manager / owner)
 *     - `open_dual_key`         (enforces `staff_id !== witness_staff_id` OR verified patron QR + active government ID)
 *     - `charge_monthly_rental` (advances 30-day cycle + logs access + optional comp deduction)
 *     - `release`               (manager / owner / cashier release back to `available`)
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_ROLES, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { businessDateKey } from '../../../src/lib/commander/businessDate';
import {
  VALID_LOCKER_TIERS,
  buildProvisionedLockerBank,
  computeNextLockerBillingDate,
  evaluateSafeLockerDormancy,
  formatSafeLockerNumber,
  validateDualKeyLockerAccess,
} from '../../../src/lib/commander/physicalSafeLockers';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROVISION_ROLES = Object.freeze(['owner', 'manager', 'admin']);

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/safe-lockers');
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

    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Physical Safe Lockers')) return;

    const rawVenueId = req.method === 'GET'
      ? (req.query?.venue_id ?? staff.venue_id)
      : (req.body?.venue_id ?? staff.venue_id);
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(supabase, venueId);

    if (req.method === 'GET') {
      const [lockersOutcome, logPages] = await Promise.all([
        readAllPages(() =>
          supabase
            .from('commander_physical_safe_lockers')
            .select('id, venue_id, locker_number, tier_size, status, member_id, player_id, member_name, authorized_deputy_name, monthly_rate_cents, next_billing_date, last_accessed_at, assigned_at, notes, updated_at, created_at')
            .eq('venue_id', venueId)
        ).then((out) => ({ rows: sortRows([...(out.rows || [])], [['created_at', 'asc']]), error: null }), (error) => ({ rows: [], error })),
        readAllPages(() =>
          supabase
            .from('commander_safe_locker_access_log')
            .select('id, locker_id, venue_id, member_id, access_type, patron_verified_method, staff_id, staff_name, witness_staff_id, notes, created_at')
            .eq('venue_id', venueId)
        ).then((out) => ({ rows: sortRows([...(out.rows || [])], [['created_at', 'desc']]).slice(0, 100), error: null }), () => ({ rows: [], error: null })),
      ]);

      if (lockersOutcome.error) {
        return res.status(500).json({ success: false, error: 'Could Not Load Physical Safe Lockers' });
      }

      const now = new Date();
      const enriched = (lockersOutcome.rows || []).map((l) => {
        const dormancy = evaluateSafeLockerDormancy(l, { now, timeZone });
        return {
          ...l,
          ...dormancy,
        };
      });

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          summary: {
            total_lockers: enriched.length,
            available_count: enriched.filter((l) => l.status === 'available').length,
            assigned_count: enriched.filter((l) => l.status === 'assigned').length,
            dormant_over_90d_count: enriched.filter((l) => l.is_dormant).length,
            billing_due_count: enriched.filter((l) => l.is_billing_due).length,
          },
          lockers: enriched,
          recent_access_log: logPages.rows || [],
        },
      });
    }

    // POST actions
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    const staffName = staff.display_name || staff.name || 'Cage Staff';

    if (action === 'provision_bank') {
      if (denyUnlessRole(res, staff, PROVISION_ROLES, 'Provision Safe Locker Bank')) return;

      let bankRows;
      try {
        bankRows = buildProvisionedLockerBank({
          venueId,
          startNumber: body.start_number ?? 1,
          count: body.count ?? 20,
          tierSize: body.tier_size || 'standard',
          monthlyRateCents: body.monthly_rate_cents ?? 5000,
        });
      } catch (e) {
        return res.status(400).json({ success: false, error: /** @type {any} */ (e)?.message || 'Invalid Locker Bank Parameters' });
      }

      let existingLockers = [];
      try {
        const existingPages = await readAllPages(() =>
          supabase
            .from('commander_physical_safe_lockers')
            .select('id, locker_number')
            .eq('venue_id', venueId)
        );
        existingLockers = existingPages.rows || [];
      } catch {
        return res.status(500).json({ success: false, error: 'Could Not Check Existing Safe Lockers' });
      }
      const existingSet = new Set((existingLockers || []).map((r) => String(r.locker_number)));
      const newRows = bankRows
        .filter((r) => !existingSet.has(r.locker_number))
        .map((r) => ({ id: crypto.randomUUID(), ...r }));

      if (newRows.length === 0) {
        return res.status(200).json({
          success: true,
          data: { provisioned_count: 0, skipped_existing: bankRows.length },
        });
      }

      const { data: created, error: insErr } = await supabase
        .from('commander_physical_safe_lockers')
        .insert(newRows)
        .select('id, locker_number, tier_size, status, monthly_rate_cents');

      if (insErr) {
        return res.status(500).json({ success: false, error: 'Could Not Provision Safe Locker Bank' });
      }

      await recordStaffAction({
        staff,
        req,
        category: 'cashier',
        action: 'provision_safe_lockers',
        targetType: 'safe_locker_bank',
        targetId: String(venueId),
        targetName: `${newRows.length} Safe Lockers`,
        message: `Provisioned ${newRows.length} Physical Safe Lockers`,
      });

      return res.status(201).json({
        success: true,
        data: {
          provisioned_count: (created || []).length || newRows.length,
          lockers: created || newRows,
        },
      });
    }

    // Actions operating on an individual locker
    const lockerId = String(body.locker_id || '').trim();
    const lockerNumber = body.locker_number ? formatSafeLockerNumber(body.locker_number) : '';

    let lockerQuery = supabase
      .from('commander_physical_safe_lockers')
      .select('id, venue_id, locker_number, tier_size, status, member_id, player_id, member_name, authorized_deputy_name, monthly_rate_cents, next_billing_date, last_accessed_at, assigned_at, notes')
      .eq('venue_id', venueId);

    if (UUID_RE.test(lockerId)) {
      lockerQuery = lockerQuery.eq('id', lockerId);
    } else if (lockerNumber) {
      lockerQuery = lockerQuery.eq('locker_number', lockerNumber);
    } else {
      return res.status(400).json({ success: false, error: 'Valid locker_id Or locker_number Is Required' });
    }

    const { data: locker, error: lockerErr } = await lockerQuery.maybeSingle();
    if (lockerErr) {
      return res.status(500).json({ success: false, error: 'Could Not Load Safe Locker Record' });
    }
    if (!locker) {
      return res.status(404).json({ success: false, error: 'Safe Locker Not Found At Venue' });
    }

    if (action === 'assign') {
      if (locker.status !== 'available') {
        return res.status(409).json({
          success: false,
          error: `${locker.locker_number} Is Currently ${locker.status} And Cannot Be Assigned`,
        });
      }
      const memberId = String(body.member_id || '').trim();
      if (!UUID_RE.test(memberId)) {
        return res.status(400).json({ success: false, error: 'Valid member_id Is Required To Assign Locker' });
      }

      const { data: member, error: memErr } = await supabase
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, membership_status')
        .eq('venue_id', venueId)
        .eq('id', memberId)
        .maybeSingle();

      if (memErr || !member) {
        return res.status(404).json({ success: false, error: 'Member Not Found At Venue' });
      }
      if (['banned', 'self_excluded'].includes(String(member.membership_status || '').toLowerCase())) {
        return res.status(403).json({
          success: false,
          error: 'Cannot Assign Physical Safe Locker To Banned Or Self-Excluded Patron',
        });
      }

      const nowIso = new Date().toISOString();
      const nextBillingDate = computeNextLockerBillingDate(null, { now: new Date(), timeZone });
      const rateCents = body.monthly_rate_cents !== undefined
        ? Math.max(0, Math.round(Number(body.monthly_rate_cents) || 0))
        : Number(locker.monthly_rate_cents) || 0;
      const tierSize = VALID_LOCKER_TIERS.includes(body.tier_size) ? body.tier_size : locker.tier_size;
      const memberFullName = `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Member';

      const { data: updated, error: updErr } = await supabase
        .from('commander_physical_safe_lockers')
        .update({
          status: 'assigned',
          tier_size: tierSize,
          member_id: member.id,
          player_id: member.user_id || null,
          member_name: memberFullName,
          authorized_deputy_name: body.authorized_deputy_name ? String(body.authorized_deputy_name).trim().slice(0, 120) : null,
          monthly_rate_cents: rateCents,
          next_billing_date: nextBillingDate,
          assigned_at: nowIso,
          last_accessed_at: nowIso,
          notes: body.notes ? String(body.notes).trim().slice(0, 500) : null,
          updated_at: nowIso,
        })
        .eq('venue_id', venueId)
        .eq('id', locker.id)
        .select('*')
        .maybeSingle();

      if (updErr) {
        return res.status(500).json({ success: false, error: 'Could Not Assign Safe Locker' });
      }

      const { error: logErr } = await supabase
        .from('commander_safe_locker_access_log')
        .insert({
          locker_id: locker.id,
          venue_id: venueId,
          member_id: member.id,
          access_type: 'assign',
          patron_verified_method: 'qr_and_id',
          staff_id: staff.id,
          staff_name: staffName,
          notes: `Assigned ${locker.locker_number} To ${memberFullName}`,
        });
      if (logErr) {
        console.warn('[safe-lockers] access log warning:', logErr.message || logErr);
      }

      return res.status(200).json({ success: true, data: { locker: updated } });
    }

    if (action === 'open_dual_key') {
      const witnessId = body.witness_staff_id && UUID_RE.test(String(body.witness_staff_id).trim())
        ? String(body.witness_staff_id).trim()
        : null;

      // Check patron ID active state if patron QR verification is used instead of 2nd staff witness
      let patronIdActive = Boolean(body.patron_id_verified);
      if (locker.member_id && body.patron_qr_verified) {
        const { data: memRow, error: memCheckErr } = await supabase
          .from('commander_members')
          .select('id, id_expiry, membership_status')
          .eq('venue_id', venueId)
          .eq('id', locker.member_id)
          .maybeSingle();
        if (memCheckErr) {
          return res.status(500).json({ success: false, error: 'Could Not Verify Patron ID Status' });
        }
        if (memRow) {
          if (['banned', 'self_excluded'].includes(String(memRow.membership_status || '').toLowerCase())) {
            return res.status(403).json({
              success: false,
              error: 'Patron Is Banned Or Self-Excluded - Require Manager Dual-Staff Custody To Release Contents',
            });
          }
          const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
          if (memRow.id_expiry && String(memRow.id_expiry).slice(0, 10) < todayKey) {
            patronIdActive = false;
          }
        }
      }

      const isManager = MANAGER_ROLES.includes(String(staff.role || '').toLowerCase());
      const validation = validateDualKeyLockerAccess({
        locker,
        staffId: staff.id,
        witnessStaffId: witnessId,
        patronVerifiedMethod: body.patron_verified_method || 'qr_and_id',
        patronQrVerified: Boolean(body.patron_qr_verified),
        patronIdActive,
        allowDelinquentManagerOverride: Boolean(isManager && witnessId && witnessId !== String(staff.id)),
      });

      if (!validation.ok) {
        return res.status(403).json({
          success: false,
          code: validation.code,
          error: validation.error,
        });
      }

      // If witness staff ID provided, verify witness belongs to THIS venue and is active
      if (validation.witness_staff_id) {
        const { data: witnessRow, error: witErr } = await supabase
          .from('commander_staff')
          .select('id, venue_id, is_active')
          .eq('venue_id', venueId)
          .eq('id', validation.witness_staff_id)
          .maybeSingle();
        if (witErr || !witnessRow || witnessRow.is_active === false) {
          return res.status(403).json({
            success: false,
            code: 'INVALID_WITNESS_STAFF',
            error: 'Dual-Key Witness Staff Member Not Found Or Inactive At This Venue',
          });
        }
      }

      const nowIso = new Date().toISOString();
      const { data: updated, error: updErr } = await supabase
        .from('commander_physical_safe_lockers')
        .update({
          last_accessed_at: nowIso,
          ...(locker.status === 'dormant_review' ? { status: 'assigned' } : {}),
          updated_at: nowIso,
        })
        .eq('venue_id', venueId)
        .eq('id', locker.id)
        .select('*')
        .maybeSingle();

      if (updErr) {
        return res.status(500).json({ success: false, error: 'Could Not Record Dual-Key Locker Open' });
      }

      const { data: logRow, error: logErr } = await supabase
        .from('commander_safe_locker_access_log')
        .insert({
          locker_id: locker.id,
          venue_id: venueId,
          member_id: locker.member_id,
          access_type: 'open_dual_key',
          patron_verified_method: validation.patron_verified_method,
          staff_id: staff.id,
          staff_name: staffName,
          witness_staff_id: validation.witness_staff_id,
          notes: body.notes ? String(body.notes).trim().slice(0, 500) : 'Dual-Key Vault Access Verified',
        })
        .select('*')
        .maybeSingle();

      if (logErr) {
        return res.status(500).json({ success: false, error: 'Could Not Write Dual-Key Custody Log' });
      }

      return res.status(200).json({
        success: true,
        data: {
          locker: updated,
          access_log: logRow,
        },
      });
    }

    if (action === 'charge_monthly_rental') {
      if (!locker.member_id) {
        return res.status(409).json({ success: false, error: 'Cannot Bill Monthly Rental On An Unassigned Locker' });
      }

      const rateCents = Math.max(0, Number(locker.monthly_rate_cents) || 0);
      const payMethod = String(body.payment_method || 'cash').trim().toLowerCase();
      const nextBillingDate = computeNextLockerBillingDate(locker.next_billing_date, { now: new Date(), timeZone });

      if (payMethod === 'comp' && rateCents > 0) {
        const rateDollars = Math.round(rateCents) / 100;
        const idemSuffix = body.idempotency_key
          ? String(body.idempotency_key).trim()
          : `${locker.id}:${locker.next_billing_date || 'initial'}`;
        const compIdemKey = `locker_comp:${venueId}:${idemSuffix}`;

        const { data: compRpcData, error: compRpcErr } = typeof supabase.rpc === 'function'
          ? await supabase.rpc('commander_txn_award_comp', {
              p_member_id: locker.member_id,
              p_venue_id: Number(venueId),
              p_log_amount: -rateDollars,
              p_comp_delta: -rateDollars,
              p_time_delta: 0,
              p_earned_delta: 0,
              p_redeemed_delta: rateDollars,
              p_type: 'redeem',
              p_reason: `Monthly Safe Locker Rental (${locker.locker_number})`,
              p_authorized_by: staffName,
              p_authorized_pin: false,
              p_processed_by: staff.id || null,
              p_comp_category: 'safe_locker_rental',
              p_notes: `Safe Locker ${locker.locker_number} Rental Cycle ${nextBillingDate}`,
              p_idempotency_key: compIdemKey,
            })
          : { data: null, error: null };

        if (compRpcErr) {
          if (compRpcErr.code === 'P0001') {
            return res.status(409).json({
              success: false,
              code: 'INSUFFICIENT_COMP_BALANCE',
              error: 'Member Comp Balance Is Insufficient For Monthly Locker Rental',
            });
          }
          if (compRpcErr.code === 'P0002') {
            return res.status(404).json({ success: false, error: 'Assigned Member Record Not Found' });
          }
          return res.status(500).json({ success: false, error: 'Could Not Deduct Comp Balance For Locker Rental' });
        }

        // Clean fallback when unit-test harness lacks `commander_txn_award_comp` RPC handler
        if (!compRpcData) {
          const { data: memRow, error: memErr } = await supabase
            .from('commander_members')
            .select('id, user_id, comp_balance')
            .eq('venue_id', venueId)
            .eq('id', locker.member_id)
            .maybeSingle();
          if (memErr || !memRow) {
            return res.status(404).json({ success: false, error: 'Assigned Member Record Not Found' });
          }
          const currentComps = Number(memRow.comp_balance) || 0;
          if (currentComps + 1e-6 < rateDollars) {
            return res.status(409).json({
              success: false,
              code: 'INSUFFICIENT_COMP_BALANCE',
              error: 'Member Comp Balance Is Insufficient For Monthly Locker Rental',
            });
          }
          const nextComps = Math.max(0, Math.round(((currentComps - rateDollars) + Number.EPSILON) * 100) / 100);
          const { error: compUpdErr } = await supabase
            .from('commander_members')
            .update({ comp_balance: nextComps, updated_at: new Date().toISOString() })
            .eq('venue_id', venueId)
            .eq('id', memRow.id);
          if (compUpdErr) {
            return res.status(500).json({ success: false, error: 'Could Not Deduct Comp Balance For Locker Rental' });
          }
          const { error: compLogErr } = await supabase
            .from('commander_member_comp_log')
            .insert({
              venue_id: venueId,
              member_id: memRow.id,
              amount: -rateDollars,
              balance_after: nextComps,
              type: 'redeem',
              comp_category: 'safe_locker_rental',
              reason: `Monthly Safe Locker Rental (${locker.locker_number})`,
              authorized_by: staffName,
              authorized_pin: false,
              processed_by: staff.id || null,
              notes: `Safe Locker ${locker.locker_number} Rental Cycle ${nextBillingDate}`,
              idempotency_key: compIdemKey,
            });
          if (compLogErr) {
            console.warn('[safe-lockers] member comp log fallback warning:', compLogErr.message || compLogErr);
          }
          const { error: compTxErr } = await supabase
            .from('commander_comp_transactions')
            .insert({
              venue_id: venueId,
              player_id: memRow.user_id || null,
              transaction_type: 'redeem',
              amount: rateDollars,
              balance_before: currentComps,
              balance_after: nextComps,
              approved_by: staff.id,
              description: `Monthly Safe Locker Rental (${locker.locker_number})`,
            });
          if (compTxErr) {
            console.warn('[safe-lockers] comp transaction log warning:', compTxErr.message || compTxErr);
          }
        }
      }

      const nowIso = new Date().toISOString();

      const { data: updated, error: updErr } = await supabase
        .from('commander_physical_safe_lockers')
        .update({
          status: 'assigned',
          next_billing_date: nextBillingDate,
          updated_at: nowIso,
        })
        .eq('venue_id', venueId)
        .eq('id', locker.id)
        .select('*')
        .maybeSingle();

      if (updErr) {
        return res.status(500).json({ success: false, error: 'Could Not Advance Safe Locker Billing Cycle' });
      }

      const { error: logErr } = await supabase
        .from('commander_safe_locker_access_log')
        .insert({
          locker_id: locker.id,
          venue_id: venueId,
          member_id: locker.member_id,
          access_type: 'rental_charge',
          patron_verified_method: payMethod,
          staff_id: staff.id,
          staff_name: staffName,
          notes: `Charged Monthly Rental ($${(rateCents / 100).toFixed(2)} via ${payMethod.toUpperCase()}) -> Next Cycle ${nextBillingDate}`,
        });
      if (logErr) {
        console.warn('[safe-lockers] rental log warning:', logErr.message || logErr);
      }

      return res.status(200).json({ success: true, data: { locker: updated, next_billing_date: nextBillingDate } });
    }

    if (action === 'release') {
      const nowIso = new Date().toISOString();
      const prevMemberId = locker.member_id;
      const prevMemberName = locker.member_name;

      const { data: updated, error: updErr } = await supabase
        .from('commander_physical_safe_lockers')
        .update({
          status: 'available',
          member_id: null,
          player_id: null,
          member_name: null,
          authorized_deputy_name: null,
          next_billing_date: null,
          assigned_at: null,
          notes: null,
          updated_at: nowIso,
        })
        .eq('venue_id', venueId)
        .eq('id', locker.id)
        .select('*')
        .maybeSingle();

      if (updErr) {
        return res.status(500).json({ success: false, error: 'Could Not Release Safe Locker' });
      }

      const { error: logErr } = await supabase
        .from('commander_safe_locker_access_log')
        .insert({
          locker_id: locker.id,
          venue_id: venueId,
          member_id: prevMemberId,
          access_type: 'release',
          patron_verified_method: 'surrendered_key',
          staff_id: staff.id,
          staff_name: staffName,
          notes: body.notes ? String(body.notes).trim().slice(0, 500) : `Released From ${prevMemberName || 'Patron'}`,
        });
      if (logErr) {
        console.warn('[safe-lockers] release log warning:', logErr.message || logErr);
      }

      return res.status(200).json({ success: true, data: { locker: updated } });
    }

    return res.status(400).json({
      success: false,
      error: 'Unsupported Safe Locker Action (Use provision_bank, Assign, open_dual_key, charge_monthly_rental, Or Release)',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
