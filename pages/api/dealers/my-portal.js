// @ts-check
/**
 * Mobile Dealer Self-Service Portal & Certified Shift-Swap Marketplace API
 * Phase 3 Wave 2 - Item #3
 *
 * GET  /api/commander/dealers/my-portal
 *      Returns authenticated dealer/staff member's upcoming `commander_staff_shifts`,
 *      verified `commander_dealer_rotations` downs, `commander_dealer_toke_settlements`
 *      nightly payouts + YTD IRS Form 4070 summary, and open shift swaps.
 * POST /api/commander/dealers/my-portal
 *      `propose_swap` | `claim_swap` | `approve_swap` | `cancel_swap`
 *      Enforces game qualification (`canDealerClaimShiftSwap`), prevents self-claims,
 *      and gates schedule reassignment behind manager approval (`MANAGER_ROLES`).
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, hasRole, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { setDeskKey } from '../../../src/lib/commander/deskCustomizationWrite';
import { businessDateKey, yearOfKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import {
  canDealerClaimShiftSwap,
  normalizeCertificationList,
  summarizeDealerYtd4070Tips,
} from '../../../src/lib/commander/dealerPortalQualification';
import { readAllPages, sortRows } from '../../../src/lib/commander/pagedRead';

export const DEALER_PORTAL_ROLES = ['owner', 'manager', 'admin', 'dualrate', 'floor', 'dealer'];

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('dealers/my-portal');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/** @param {() => any} buildQuery */
function pagedQuery(buildQuery) {
  return readAllPages(buildQuery).then(
    (r) => ({ data: r.rows, error: null }),
    (error) => ({ data: null, error }),
  );
}

async function loadVenueShiftSwaps(sb, venueId) {
  const { data, error } = await sb
    .from('commander_venue_settings')
    .select('desk_customization')
    .eq('venue_id', venueId)
    .maybeSingle();
  if (error) throw error;
  const raw = data?.desk_customization?.dealer_shift_swaps;
  return Array.isArray(raw) ? raw : [];
}

/**
 * Persist a dealer shift-swap mutation via `setDeskKey` with up to 2 conflict
 * retries (3 total attempts), re-reading fresh `dealer_shift_swaps` before
 * re-applying `buildNextSwaps(freshSwaps)` on `saved.conflict === true`.
 */
async function saveShiftSwapsWithConflictRetry(
  sb,
  { venueId, updatedBy, initialSwaps = null, buildNextSwaps },
) {
  let currentSwaps = Array.isArray(initialSwaps)
    ? initialSwaps
    : await loadVenueShiftSwaps(sb, venueId);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) {
      currentSwaps = await loadVenueShiftSwaps(sb, venueId);
    }
    const built = buildNextSwaps(currentSwaps, attempt);
    if (!built || built.abortResponse) {
      return built || { ok: false };
    }
    const saved = await setDeskKey(sb, {
      venueId,
      path: ['dealer_shift_swaps'],
      value: built.nextSwaps,
      updatedBy,
    });
    if (saved && !saved.error && !saved.conflict) {
      return { ok: true, saved, nextSwaps: built.nextSwaps, value: built.value };
    }
    if (!saved?.conflict) {
      return { ok: false, saved };
    }
  }
  return { ok: false, conflict: true };
}

async function resolveDealerProfileForStaff(sb, venueId, staff) {
  const staffId = staff?.id ? String(staff.id) : '';
  const linkedUserId = staff?.linked_user_id || staff?.user_id || null;
  const displayName = String(staff?.display_name || staff?.name || '').trim().toLowerCase();

  const { rows: dealers } = await readAllPages(() =>
    sb
      .from('commander_dealers')
      .select('id, name, employee_id, user_id, current_status, certified_games, skill_level, is_active')
      .eq('venue_id', venueId)
      .eq('is_active', true),
  );
  const list = Array.isArray(dealers) ? dealers : [];

  const byUser = linkedUserId
    ? list.find((d) => d.user_id && String(d.user_id) === String(linkedUserId))
    : null;
  if (byUser) return byUser;

  const byId = staffId ? list.find((d) => String(d.id) === staffId) : null;
  if (byId) return byId;

  const byName = displayName
    ? list.find((d) => String(d.name || '').trim().toLowerCase() === displayName)
    : null;
  return byName || null;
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

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, DEALER_PORTAL_ROLES, 'Dealer Self-Service Portal')) return;

    const rawVenueId = req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id;
    const venueId = Number(rawVenueId ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Dealer Self-Service Portal')) return;

    const sb = getSupabase();
    const { timeZone: tz, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const todayKey = businessDateKey(new Date(), tz, rolloverHour);
    const currentTaxYear = yearOfKey(todayKey);

    if (req.method === 'GET') {
      const dealerProfile = await resolveDealerProfileForStaff(sb, venueId, staff);
      const dealerCertifications = normalizeCertificationList(dealerProfile?.certified_games || []);

      const [shiftsRes, rotationsRes, tokesRes, swaps] = await Promise.all([
        pagedQuery(() =>
          sb
            .from('commander_staff_shifts')
            .select('id, venue_id, staff_id, staff_name, staff_role, shift_date, start_time, end_time, notes')
            .eq('venue_id', String(venueId))
            .eq('staff_id', staff.id)
            .gte('shift_date', todayKey),
        ),
        dealerProfile?.id
          ? pagedQuery(() =>
              sb
                .from('commander_dealer_rotations')
                .select('id, dealer_id, dealer_name, table_number, started_at, ended_at, duration_minutes, hands_dealt, rotation_date')
                .eq('venue_id', venueId)
                .eq('dealer_id', dealerProfile.id),
            )
          : Promise.resolve({ data: [], error: null }),
        pagedQuery(() =>
          sb
            .from('commander_dealer_toke_settlements')
            .select('id, business_date, settlement_type, dealer_id, staff_id, dealer_name, downs_dealt, gross_amount_cents, declared_tips_cents, payment_method, created_at')
            .eq('venue_id', venueId),
        ),
        loadVenueShiftSwaps(sb, venueId),
      ]);

      if (shiftsRes.error) throw shiftsRes.error;
      if (rotationsRes.error) throw rotationsRes.error;
      if (tokesRes.error) throw tokesRes.error;

      const sortedShifts = sortRows(Array.isArray(shiftsRes.data) ? shiftsRes.data : [], [
        ['shift_date', 'asc'],
        ['start_time', 'asc'],
      ]);
      const sortedTokes = sortRows(Array.isArray(tokesRes.data) ? tokesRes.data : [], [
        ['business_date', 'desc'],
      ]);
      const myTokes = sortedTokes.filter((row) => {
        if (row.staff_id && String(row.staff_id) === String(staff.id)) return true;
        if (dealerProfile?.id && row.dealer_id && String(row.dealer_id) === String(dealerProfile.id)) return true;
        return false;
      });

      const ytd4070 = summarizeDealerYtd4070Tips(myTokes, { taxYear: currentTaxYear });
      const rotations = sortRows(Array.isArray(rotationsRes.data) ? rotationsRes.data : [], [
        ['started_at', 'desc'],
      ]);
      const completedRotations = rotations.filter((r) => Boolean(r.ended_at));

      const decoratedSwaps = swaps
        .filter((sw) => sw && sw.status !== 'cancelled')
        .map((sw) => {
          const check = canDealerClaimShiftSwap({
            dealerCertifications,
            requiredGames: sw.required_games || [],
            proposerStaffId: sw.proposer_staff_id,
            claimantStaffId: staff.id,
          });
          return {
            ...sw,
            viewer_can_claim: sw.status === 'open' && check.allowed,
            viewer_qualification_reason: check.reason,
            viewer_missing_certifications: check.missing_certifications,
          };
        });

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          business_date: todayKey,
          staff_member: {
            id: staff.id,
            display_name: staff.display_name || dealerProfile?.name || 'Dealer',
            role: staff.role,
          },
          dealer_profile: dealerProfile
            ? {
                id: dealerProfile.id,
                name: dealerProfile.name,
                employee_id: dealerProfile.employee_id || null,
                current_status: dealerProfile.current_status || 'available',
                certified_games: dealerCertifications,
              }
            : null,
          upcoming_shifts: sortedShifts,
          verified_downs: {
            recent_count: completedRotations.length,
            active_down: rotations.find((r) => !r.ended_at) || null,
            rotations: rotations.slice(0, 50),
          },
          toke_settlements: myTokes.slice(0, 100),
          ytd_irs_4070_summary: ytd4070,
          shift_swaps: decoratedSwaps,
        },
      });
    }

    // POST actions: propose_swap | claim_swap | approve_swap | cancel_swap
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || '').trim().toLowerCase();
    if (!['propose_swap', 'claim_swap', 'approve_swap', 'cancel_swap'].includes(action)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_ACTION', message: 'Action Must Be propose_swap, claim_swap, approve_swap, Or cancel_swap' },
      });
    }
    const swaps = await loadVenueShiftSwaps(sb, venueId);
    const nowIso = new Date().toISOString();

    if (action === 'propose_swap') {
      const shiftId = String(body.shift_id || '').trim();
      if (!shiftId) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'shift_id Is Required To Propose A Swap' },
        });
      }

      const { data: shiftRow, error: shiftErr } = await sb
        .from('commander_staff_shifts')
        .select('id, venue_id, staff_id, staff_name, staff_role, shift_date, start_time, end_time, notes')
        .eq('id', shiftId)
        .eq('venue_id', String(venueId))
        .maybeSingle();

      if (shiftErr) throw shiftErr;
      if (!shiftRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'SHIFT_NOT_FOUND', message: 'Shift Not Found At This Venue' },
        });
      }

      const isManager = hasRole(staff, MANAGER_ROLES);
      if (!isManager && String(shiftRow.staff_id) !== String(staff.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'NOT_SHIFT_OWNER', message: 'You Can Only Propose Swaps For Your Own Assigned Shifts' },
        });
      }

      const existingOpen = swaps.find(
        (sw) => String(sw.shift_id) === shiftId && ['open', 'claimed_pending_approval'].includes(sw.status),
      );
      if (existingOpen) {
        return res.status(409).json({
          success: false,
          error: { code: 'SWAP_ALREADY_OPEN', message: 'An Active Shift-Swap Listing Already Exists For This Shift' },
        });
      }

      const requiredGames = normalizeCertificationList(body.required_games || []);
      const swapEntry = {
        id: crypto.randomUUID(),
        shift_id: shiftRow.id,
        shift_date: shiftRow.shift_date,
        start_time: shiftRow.start_time,
        end_time: shiftRow.end_time,
        proposer_staff_id: shiftRow.staff_id,
        proposer_name: shiftRow.staff_name || staff.display_name || 'Dealer',
        required_games: requiredGames,
        reason_note: body.note ? String(body.note).trim().slice(0, 240) : null,
        status: 'open',
        claimed_by_staff_id: null,
        claimed_by_name: null,
        claimed_at: null,
        approved_by_staff_id: null,
        approved_at: null,
        created_at: nowIso,
      };

      const writeOutcome = await saveShiftSwapsWithConflictRetry(sb, {
        venueId,
        updatedBy: staff.linked_user_id || staff.user_id || null,
        initialSwaps: swaps,
        buildNextSwaps: (freshSwaps) => {
          const duplicateOpen = freshSwaps.find(
            (sw) => String(sw?.shift_id) === shiftId && ['open', 'claimed_pending_approval'].includes(sw?.status),
          );
          if (duplicateOpen) {
            return {
              abortResponse: {
                status: 409,
                body: {
                  success: false,
                  error: { code: 'SWAP_ALREADY_OPEN', message: 'An Active Shift-Swap Listing Already Exists For This Shift' },
                },
              },
            };
          }
          return {
            nextSwaps: [swapEntry, ...freshSwaps].slice(0, 300),
            value: swapEntry,
          };
        },
      });
      if (writeOutcome?.abortResponse) {
        return res.status(writeOutcome.abortResponse.status).json(writeOutcome.abortResponse.body);
      }
      if (!writeOutcome?.ok) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Save Shift-Swap Proposal' },
        });
      }

      return res.status(201).json({
        success: true,
        data: { swap: swapEntry },
      });
    }

    if (action === 'claim_swap') {
      const swapId = String(body.swap_id || '').trim();
      const idx = swaps.findIndex((sw) => String(sw?.id) === swapId);
      if (!swapId || idx < 0) {
        return res.status(404).json({
          success: false,
          error: { code: 'SWAP_NOT_FOUND', message: 'Shift-Swap Listing Not Found' },
        });
      }
      const targetSwap = swaps[idx];
      if (targetSwap.status !== 'open') {
        return res.status(409).json({
          success: false,
          error: { code: 'SWAP_NOT_OPEN', message: 'Shift-Swap Listing Is No Longer Open' },
        });
      }

      const dealerProfile = await resolveDealerProfileForStaff(sb, venueId, staff);
      const dealerCertifications = normalizeCertificationList(dealerProfile?.certified_games || []);
      const qualification = canDealerClaimShiftSwap({
        dealerCertifications,
        requiredGames: targetSwap.required_games || [],
        proposerStaffId: targetSwap.proposer_staff_id,
        claimantStaffId: staff.id,
      });

      if (!qualification.allowed) {
        return res.status(422).json({
          success: false,
          error: {
            code: qualification.code,
            message: qualification.reason,
            missing_certifications: qualification.missing_certifications,
          },
        });
      }

      const writeOutcome = await saveShiftSwapsWithConflictRetry(sb, {
        venueId,
        updatedBy: staff.linked_user_id || staff.user_id || null,
        initialSwaps: swaps,
        buildNextSwaps: (freshSwaps) => {
          const freshIdx = freshSwaps.findIndex((sw) => String(sw?.id) === swapId);
          if (freshIdx < 0) {
            return {
              abortResponse: {
                status: 404,
                body: { success: false, error: { code: 'SWAP_NOT_FOUND', message: 'Shift-Swap Listing Not Found' } },
              },
            };
          }
          const freshTarget = freshSwaps[freshIdx];
          if (freshTarget.status !== 'open') {
            return {
              abortResponse: {
                status: 409,
                body: { success: false, error: { code: 'SWAP_NOT_OPEN', message: 'Shift-Swap Listing Is No Longer Open' } },
              },
            };
          }
          const nextItem = {
            ...freshTarget,
            status: 'claimed_pending_approval',
            claimed_by_staff_id: staff.id,
            claimed_by_name: staff.display_name || dealerProfile?.name || 'Dealer',
            claimed_at: nowIso,
          };
          const copy = freshSwaps.slice();
          copy[freshIdx] = nextItem;
          return { nextSwaps: copy, value: nextItem };
        },
      });
      if (writeOutcome?.abortResponse) {
        return res.status(writeOutcome.abortResponse.status).json(writeOutcome.abortResponse.body);
      }
      if (!writeOutcome?.ok) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Record Shift-Swap Claim' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { swap: writeOutcome.value },
      });
    }

    if (action === 'approve_swap') {
      if (denyUnlessRole(res, staff, MANAGER_ROLES, 'Approving Dealer Shift Swaps')) return;
      const swapId = String(body.swap_id || '').trim();
      const idx = swaps.findIndex((sw) => String(sw?.id) === swapId);
      if (!swapId || idx < 0) {
        return res.status(404).json({
          success: false,
          error: { code: 'SWAP_NOT_FOUND', message: 'Shift-Swap Listing Not Found' },
        });
      }
      const targetSwap = swaps[idx];
      if (targetSwap.status !== 'claimed_pending_approval' || !targetSwap.claimed_by_staff_id) {
        return res.status(409).json({
          success: false,
          error: { code: 'SWAP_NOT_CLAIMED', message: 'Only Claimed Swaps Pending Approval May Be Approved' },
        });
      }

      const { data: updatedShift, error: shiftUpdateErr } = await sb
        .from('commander_staff_shifts')
        .update({
          staff_id: targetSwap.claimed_by_staff_id,
          staff_name: targetSwap.claimed_by_name || 'Dealer',
        })
        .eq('id', targetSwap.shift_id)
        .eq('venue_id', String(venueId))
        .select('id, staff_id, staff_name, shift_date, start_time, end_time')
        .maybeSingle();

      if (shiftUpdateErr) throw shiftUpdateErr;

      const writeOutcome = await saveShiftSwapsWithConflictRetry(sb, {
        venueId,
        updatedBy: staff.linked_user_id || staff.user_id || null,
        initialSwaps: swaps,
        buildNextSwaps: (freshSwaps) => {
          const freshIdx = freshSwaps.findIndex((sw) => String(sw?.id) === swapId);
          const baseItem = freshIdx >= 0 ? freshSwaps[freshIdx] : targetSwap;
          const approvedItem = {
            ...baseItem,
            status: 'approved',
            approved_by_staff_id: staff.id,
            approved_at: nowIso,
          };
          const copy = freshSwaps.slice();
          if (freshIdx >= 0) copy[freshIdx] = approvedItem;
          else copy.unshift(approvedItem);
          return { nextSwaps: copy, value: approvedItem };
        },
      });
      if (!writeOutcome?.ok) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Shift Reassigned But Swap Ledger Update Failed' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { swap: writeOutcome.value, shift: updatedShift },
      });
    }

    if (action === 'cancel_swap') {
      const swapId = String(body.swap_id || '').trim();
      const idx = swaps.findIndex((sw) => String(sw?.id) === swapId);
      if (!swapId || idx < 0) {
        return res.status(404).json({
          success: false,
          error: { code: 'SWAP_NOT_FOUND', message: 'Shift-Swap Listing Not Found' },
        });
      }
      const targetSwap = swaps[idx];
      const isManager = hasRole(staff, MANAGER_ROLES);
      if (!isManager && String(targetSwap.proposer_staff_id) !== String(staff.id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Only The Proposer Or A Manager May Cancel This Swap' },
        });
      }

      const writeOutcome = await saveShiftSwapsWithConflictRetry(sb, {
        venueId,
        updatedBy: staff.linked_user_id || staff.user_id || null,
        initialSwaps: swaps,
        buildNextSwaps: (freshSwaps) => {
          const freshIdx = freshSwaps.findIndex((sw) => String(sw?.id) === swapId);
          if (freshIdx < 0) {
            return {
              abortResponse: {
                status: 404,
                body: { success: false, error: { code: 'SWAP_NOT_FOUND', message: 'Shift-Swap Listing Not Found' } },
              },
            };
          }
          const cancelledItem = { ...freshSwaps[freshIdx], status: 'cancelled', cancelled_at: nowIso };
          const copy = freshSwaps.slice();
          copy[freshIdx] = cancelledItem;
          return { nextSwaps: copy, value: cancelledItem };
        },
      });
      if (writeOutcome?.abortResponse) {
        return res.status(writeOutcome.abortResponse.status).json(writeOutcome.abortResponse.body);
      }
      if (!writeOutcome?.ok) {
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Cancel Shift-Swap Listing' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { swap: writeOutcome.value, message: 'Shift-Swap Listing Cancelled' },
      });
    }
    return undefined;
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/dealers/my-portal] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
