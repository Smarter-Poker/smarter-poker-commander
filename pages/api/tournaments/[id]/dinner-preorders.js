/**
 * Tournament Dinner-Break Pre-Order & Staggered Pickup Waves API (P2-23)
 *
 * GET   /api/commander/tournaments/[id]/dinner-preorders
 *   - Staff (`x-staff-session`): lists all pre-orders for the tournament + wave counts.
 *   - Player (`Authorization: Bearer <jwt>`): lists the authenticated player's own
 *     pre-orders for this tournament + anonymized wave queue counts (`1..3`).
 *
 * POST  /api/commander/tournaments/[id]/dinner-preorders
 *   - Accepts authenticated player (`guardUser` / `getUser`) OR `guardStaff`.
 *   - Verifies tournament belongs to venue.
 *   - Auto-assigns balanced `pickup_wave` (`1..3`) when omitted.
 *   - Deducts comps safely via `commander_txn_award_comp` when `payment_method === 'comps'`.
 *
 * PATCH /api/commander/tournaments/[id]/dinner-preorders
 *   - Staff only (`guardStaff` + venue scope): advances `status` cleanly along
 *     `ordered -> preparing -> ready -> picked_up` (or `cancelled`).
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff, guardUser } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_PAYMENT_METHODS = new Set(['comps', 'prepaid', 'cash_at_counter']);
const ALLOWED_STATUS_TRANSITIONS = Object.freeze({
  ordered: ['preparing', 'ready', 'cancelled'],
  preparing: ['ready', 'picked_up', 'cancelled'],
  ready: ['picked_up'],
  picked_up: [],
  cancelled: [],
});

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/dinner-preorders');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Pick the staggered pickup wave (`1`, `2`, or `3`) with the fewest active orders.
 */
export function selectBalancedPickupWave(existingOrders = []) {
  const counts = { 1: 0, 2: 0, 3: 0 };
  for (const row of Array.isArray(existingOrders) ? existingOrders : []) {
    if (!row || row.status === 'cancelled') continue;
    const w = Number(row.pickup_wave);
    if (w === 1 || w === 2 || w === 3) {
      counts[w] += 1;
    }
  }
  let bestWave = 1;
  for (const w of [2, 3]) {
    if (counts[w] < counts[bestWave]) {
      bestWave = w;
    }
  }
  return { wave: bestWave, waveCounts: counts };
}

function sanitizeOrderItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 25) return null;
  const out = [];
  let computedTotalCents = 0;
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') return null;
    const name = String(item.name || item.title || '').trim().slice(0, 120);
    if (!name) return null;
    const quantity = Math.max(1, Math.min(20, Math.round(Number(item.quantity ?? 1) || 1)));
    const unitPriceCents = Math.max(0, Math.round(Number(item.price_cents ?? item.unit_price_cents ?? 0) || 0));
    if (unitPriceCents > 100_000) return null;
    computedTotalCents += quantity * unitPriceCents;
    out.push({
      name,
      quantity,
      price_cents: unitPriceCents,
      ...(item.notes ? { notes: String(item.notes).trim().slice(0, 160) } : {}),
    });
  }
  return { items: out, computedTotalCents };
}

async function resolveCaller(req, res, { staffOnly = false } = {}) {
  const hasStaffHeader = Boolean(req.headers?.['x-staff-session']);
  if (staffOnly || hasStaffHeader) {
    const staff = await guardStaff(req, res);
    if (!staff) return null;
    return { kind: 'staff', staff, user: null };
  }
  const user = await guardUser(req, res);
  if (!user) return null;
  return { kind: 'player', staff: null, user };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!['GET', 'POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST, PATCH');
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const rawId = Array.isArray(req.query?.id) ? req.query.id[0] : req.query?.id;
    const tournamentId = String(rawId || '').trim();
    if (!UUID_RE.test(tournamentId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Tournament UUID Is Required' },
      });
    }

    const caller = await resolveCaller(req, res, { staffOnly: req.method === 'PATCH' });
    if (!caller) return;

    const sb = getSupabase();
    const { data: tournament, error: tErr } = await sb
      .from('commander_tournaments')
      .select('id, venue_id, name, status')
      .eq('id', tournamentId)
      .maybeSingle();

    if (tErr) {
      console.error('[dinner-preorders] tournament lookup failed:', tErr.message || tErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Tournament' },
      });
    }
    if (!tournament || !tournament.venue_id) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    const venueId = Number(tournament.venue_id);
    if (caller.kind === 'staff') {
      if (denyCrossVenue(res, caller.staff, { venue_id: venueId }, 'Tournament Dinner Pre-Orders')) {
        return;
      }
    }

    // ── GET: List Pre-Orders + Staggered Wave Counts ──
    if (req.method === 'GET') {
      const { data: allRows, error: listErr } = await sb
        .from('commander_dinner_preorders')
        .select('id, venue_id, tournament_id, member_id, player_id, player_name, table_number, seat_number, pickup_wave, items, payment_method, amount_cents, status, notes, created_at, updated_at')
        .eq('venue_id', venueId)
        .eq('tournament_id', tournamentId)
        .order('pickup_wave', { ascending: true })
        .order('created_at', { ascending: true })
        .limit(500);

      if (listErr) {
        console.error('[dinner-preorders] list failed:', listErr.message || listErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Dinner Pre-Orders' },
        });
      }

      const rows = Array.isArray(allRows) ? allRows : [];
      const { waveCounts, wave: recommendedWave } = selectBalancedPickupWave(rows);

      let visibleOrders = rows;
      if (caller.kind === 'player') {
        const userId = String(caller.user.id);
        visibleOrders = rows.filter((r) => r.player_id && String(r.player_id) === userId);
      }

      return res.status(200).json({
        success: true,
        data: {
          tournament_id: tournamentId,
          venue_id: venueId,
          wave_counts: waveCounts,
          recommended_wave: recommendedWave,
          orders: visibleOrders,
        },
      });
    }

    // ── PATCH: Staff Wave Status Progression ──
    if (req.method === 'PATCH') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const preorderId = String(body.preorder_id || body.id || '').trim();
      const nextStatus = String(body.status || '').trim().toLowerCase();

      if (!UUID_RE.test(preorderId) || !ALLOWED_STATUS_TRANSITIONS[nextStatus]) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Pre-Order ID And Target Status Are Required' },
        });
      }

      const { data: existing, error: exErr } = await sb
        .from('commander_dinner_preorders')
        .select('id, venue_id, tournament_id, status, pickup_wave')
        .eq('id', preorderId)
        .eq('venue_id', venueId)
        .eq('tournament_id', tournamentId)
        .maybeSingle();

      if (exErr) {
        console.error('[dinner-preorders] fetch order failed:', exErr.message || exErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Dinner Pre-Order' },
        });
      }
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Dinner Pre-Order Not Found' },
        });
      }

      const currentStatus = String(existing.status || 'ordered').toLowerCase();
      if (currentStatus !== nextStatus && !(ALLOWED_STATUS_TRANSITIONS[currentStatus] || []).includes(nextStatus)) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'INVALID_STATUS_TRANSITION',
            message: `Cannot Transition Dinner Pre-Order From ${currentStatus.toUpperCase()} To ${nextStatus.toUpperCase()}`,
          },
        });
      }

      const nowIso = new Date().toISOString();
      const { data: updated, error: upErr } = await sb
        .from('commander_dinner_preorders')
        .update({
          status: nextStatus,
          updated_at: nowIso,
        })
        .eq('id', preorderId)
        .eq('venue_id', venueId)
        .eq('tournament_id', tournamentId)
        .eq('status', existing.status)
        .select('*')
        .maybeSingle();

      if (upErr || !updated) {
        console.error('[dinner-preorders] status update failed:', upErr?.message || upErr);
        return res.status(409).json({
          success: false,
          error: { code: 'STATE_CHANGED', message: 'Dinner Pre-Order Status Changed — Refresh And Try Again' },
        });
      }

      return res.status(200).json({
        success: true,
        data: { order: updated },
      });
    }

    // ── POST: Create Dinner-Break Pre-Order ──
    if (['completed', 'cancelled'].includes(String(tournament.status || '').toLowerCase())) {
      return res.status(409).json({
        success: false,
        error: { code: 'TOURNAMENT_CLOSED', message: 'Tournament Is Already Completed Or Cancelled' },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const parsedItems = sanitizeOrderItems(body.items);
    if (!parsedItems) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'At Least One Valid Menu Item Is Required' },
      });
    }

    const paymentMethod = String(body.payment_method || 'comps').trim().toLowerCase();
    if (!ALLOWED_PAYMENT_METHODS.has(paymentMethod)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Payment Method Must Be Comps, Prepaid, Or Cash At Counter' },
      });
    }

    const explicitAmountCents = body.amount_cents !== undefined && body.amount_cents !== null
      ? Math.round(Number(body.amount_cents))
      : parsedItems.computedTotalCents;
    if (!Number.isInteger(explicitAmountCents) || explicitAmountCents < 0 || explicitAmountCents > 500_000) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Order Amount' },
      });
    }
    const amountCents = Math.max(explicitAmountCents, parsedItems.computedTotalCents);

    // Determine pickup_wave (auto-balance across Waves 1..3 when omitted)
    let pickupWave = body.pickup_wave !== undefined && body.pickup_wave !== null && body.pickup_wave !== ''
      ? parseInt(body.pickup_wave, 10)
      : null;
    if (pickupWave !== null && (!Number.isInteger(pickupWave) || pickupWave < 1 || pickupWave > 10)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Pickup Wave Must Be Between 1 And 10' },
      });
    }
    if (pickupWave === null) {
      const { data: waveRows, error: waveErr } = await sb
        .from('commander_dinner_preorders')
        .select('pickup_wave, status')
        .eq('venue_id', venueId)
        .eq('tournament_id', tournamentId)
        .neq('status', 'cancelled')
        .limit(500);
      if (waveErr) {
        console.warn('[dinner-preorders] wave load warning:', waveErr.message || waveErr);
        pickupWave = 1;
      } else {
        pickupWave = selectBalancedPickupWave(waveRows || []).wave;
      }
    }

    // Resolve member & player identity
    let resolvedPlayerId = caller.kind === 'player'
      ? caller.user.id
      : (UUID_RE.test(String(body.player_id || '')) ? String(body.player_id) : null);
    let resolvedMemberId = UUID_RE.test(String(body.member_id || '')) ? String(body.member_id) : null;
    let memberRow = null;

    if (caller.kind === 'player') {
      // A player caller may only charge their own linked member record at this venue
      const { data: byUser, error: mErr } = await sb
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, comp_balance, membership_status')
        .eq('venue_id', venueId)
        .eq('user_id', caller.user.id)
        .limit(1)
        .maybeSingle();
      if (mErr) {
        console.error('[dinner-preorders] player member lookup error:', mErr.message || mErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Member Profile' },
        });
      }
      if (byUser) {
        memberRow = byUser;
        resolvedMemberId = byUser.id;
      } else {
        resolvedMemberId = null;
      }
    } else if (resolvedMemberId) {
      const { data: byId, error: mErr } = await sb
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, comp_balance, membership_status')
        .eq('venue_id', venueId)
        .eq('id', resolvedMemberId)
        .maybeSingle();
      if (mErr) {
        console.error('[dinner-preorders] staff member lookup error:', mErr.message || mErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Verify Member Profile' },
        });
      }
      if (!byId) {
        return res.status(404).json({
          success: false,
          error: { code: 'MEMBER_NOT_FOUND', message: 'Member Not Found At This Venue' },
        });
      }
      memberRow = byId;
      resolvedPlayerId = resolvedPlayerId || byId.user_id || null;
    }

    const derivedName = memberRow
      ? `${memberRow.first_name || ''} ${memberRow.last_name || ''}`.trim()
      : '';
    const playerName = String(body.player_name || derivedName || 'Tournament Player').trim().slice(0, 120);
    const tableNumber = body.table_number !== undefined && body.table_number !== null && body.table_number !== ''
      ? Math.max(1, parseInt(body.table_number, 10) || 1)
      : null;
    const seatNumber = body.seat_number !== undefined && body.seat_number !== null && body.seat_number !== ''
      ? Math.max(1, parseInt(body.seat_number, 10) || 1)
      : null;

    const orderId = UUID_RE.test(String(req.headers?.['x-idempotency-key'] || ''))
      ? String(req.headers['x-idempotency-key'])
      : crypto.randomUUID();

    // Deduct comps safely before inserting when payment_method === 'comps'
    let deductedCompDollars = 0;
    if (paymentMethod === 'comps' && amountCents > 0) {
      if (!memberRow || !resolvedMemberId) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'MEMBER_REQUIRED_FOR_COMPS',
            message: 'A Linked Club Member Account Is Required To Pay With Comps',
          },
        });
      }
      const amountDollars = Math.round(amountCents) / 100;
      const availableComps = Number(memberRow.comp_balance) || 0;
      if (availableComps + 1e-6 < amountDollars) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INSUFFICIENT_COMPS',
            message: 'Insufficient Comp Balance For Dinner Pre-Order',
          },
        });
      }

      const staffUuid = caller.kind === 'staff' && UUID_RE.test(String(caller.staff.id || ''))
        ? caller.staff.id
        : null;
      const { error: compErr } = await sb.rpc('commander_txn_award_comp', {
        p_member_id: resolvedMemberId,
        p_venue_id: venueId,
        p_log_amount: -amountDollars,
        p_comp_delta: -amountDollars,
        p_time_delta: 0,
        p_earned_delta: 0,
        p_redeemed_delta: amountDollars,
        p_type: 'redeem',
        p_reason: `Dinner Break Pre-Order (Wave ${pickupWave})`,
        p_authorized_by: caller.kind === 'staff' ? (caller.staff.display_name || 'Staff') : 'Player Self-Order',
        p_authorized_pin: false,
        p_processed_by: staffUuid,
        p_comp_category: 'food_beverage',
        p_notes: `tournament:${tournamentId}|order:${orderId}`,
        p_idempotency_key: `dinner-preorder:${orderId}`,
      });

      if (compErr) {
        console.error('[dinner-preorders] comp deduction failed:', compErr.message || compErr);
        const insufficient = /insufficient|balance|negative/i.test(String(compErr.message || ''));
        return res.status(insufficient ? 400 : 500).json({
          success: false,
          error: {
            code: insufficient ? 'INSUFFICIENT_COMPS' : 'COMP_DEDUCTION_FAILED',
            message: insufficient
              ? 'Insufficient Comp Balance For Dinner Pre-Order'
              : 'Could Not Deduct Comp Balance — Please Try Again',
          },
        });
      }
      deductedCompDollars = amountDollars;
    }

    const nowIso = new Date().toISOString();
    const { data: created, error: insErr } = await sb
      .from('commander_dinner_preorders')
      .insert({
        id: orderId,
        venue_id: venueId,
        tournament_id: tournamentId,
        member_id: resolvedMemberId,
        player_id: resolvedPlayerId,
        player_name: playerName,
        table_number: tableNumber,
        seat_number: seatNumber,
        pickup_wave: pickupWave,
        items: parsedItems.items,
        payment_method: paymentMethod,
        amount_cents: amountCents,
        status: 'ordered',
        notes: body.notes ? String(body.notes).trim().slice(0, 240) : null,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('*')
      .maybeSingle();

    if (insErr || !created) {
      if (deductedCompDollars > 0 && resolvedMemberId) {
        const { error: refundErr } = await sb.rpc('commander_txn_award_comp', {
          p_member_id: resolvedMemberId,
          p_venue_id: venueId,
          p_log_amount: deductedCompDollars,
          p_comp_delta: deductedCompDollars,
          p_time_delta: 0,
          p_earned_delta: 0,
          p_redeemed_delta: -deductedCompDollars,
          p_type: 'void',
          p_reason: 'Refund For Failed Dinner Pre-Order Insert',
          p_authorized_by: 'System Rollback',
          p_authorized_pin: false,
          p_processed_by: null,
          p_comp_category: 'food_beverage',
          p_notes: `rollback:${orderId}`,
          p_idempotency_key: `dinner-preorder-rollback:${orderId}`,
        });
        if (refundErr) {
          console.error('[dinner-preorders] CRITICAL comp rollback failure:', refundErr.message || refundErr);
        }
      }
      console.error('[dinner-preorders] insert failed:', insErr?.message || insErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Could Not Place Dinner Pre-Order' },
      });
    }

    return res.status(201).json({
      success: true,
      data: {
        order: created,
        deducted_comp_dollars: deductedCompDollars,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.error('[dinner-preorders] unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
