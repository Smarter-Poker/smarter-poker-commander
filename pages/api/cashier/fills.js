/**
 * Table-To-Cage Chip Runner & Fill / Credit Dual-Signoff API
 * GET  /api/commander/cashier/fills?venue_id=...
 * POST /api/commander/cashier/fills  { action: 'create' | 'advance', ... }
 *
 * Persists venue fill, credit, and player chip-runner tickets inside
 * `commander_venue_settings.desk_customization.tc_config.chip_fills` and logs
 * immutable custody events to `commander_audit_logs`.
 */
import { readPreviousCreditDealer } from '../../../src/lib/commander/cashierReceiptDetails.server';
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardCageSecondFactor, guardStaff, guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_VIEW_ROLES, MANAGER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { openPinGate } from '../../../src/lib/commander/pinGuessBudget';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';

export const VALID_TICKET_TYPES = ['table_fill', 'table_credit', 'chip_runner'];
export const VALID_FILL_STATUSES = [
  'requested',
  'dispatched',
  'in_transit',
  'verified_signed',
  'cancelled',
];
export const FILL_STATUS_TRANSITIONS = {
  requested: ['dispatched', 'cancelled'],
  dispatched: ['in_transit', 'cancelled'],
  in_transit: ['verified_signed', 'cancelled'],
  verified_signed: [],
  cancelled: [],
};
export const DUAL_SIGNOFF_THRESHOLD = 1000;

const MIN_TICKET_AMOUNT = 0.01;
const MAX_TICKET_AMOUNT = 500000;
const MAX_STORED_TICKETS = 250;
const CO_SIGN_ALLOWED_ROLES = new Set(MANAGER_ROLES);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/fills');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function sanitizeBreakdown(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    const qty = Number(v);
    if (Number.isFinite(qty) && qty > 0) {
      clean[String(k).slice(0, 24)] = Math.round(qty);
    }
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

function buildTicketNumber(ticketType) {
  const prefix =
    ticketType === 'table_credit'
      ? 'CRED'
      : ticketType === 'chip_runner'
        ? 'RUN'
        : 'FILL';
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${suffix}`;
}

/**
 * Pure state-machine transition helper for Chip Fill / Credit / Runner tickets.
 * Enforces strict linear progression:
 *   requested -> dispatched -> in_transit -> verified_signed (or cancelled)
 * Requires `coSignPinVerified === true` for `verified_signed` on amounts >= $1,000.
 *
 * @param {object} ticket
 * @param {string} nextStatus
 * @param {{ actorName?: string, coSignPinVerified?: boolean, coSignActor?: string, note?: string }} [options]
 * @returns {{ ok: boolean, ticket?: object, error?: string }}
 */
export function advanceFillTicket(
  ticket,
  nextStatus,
  { actorName = 'Staff', coSignPinVerified = false, coSignActor = '', note = '' } = {}
) {
  if (!ticket || typeof ticket !== 'object') {
    return { ok: false, error: 'Fill Ticket Is Required' };
  }

  const currentStatus = String(ticket.status || 'requested').trim().toLowerCase();
  const targetStatus = String(nextStatus || '').trim().toLowerCase();

  if (!VALID_FILL_STATUSES.includes(targetStatus)) {
    return { ok: false, error: 'Invalid Target Fill Status' };
  }

  const allowedNext = FILL_STATUS_TRANSITIONS[currentStatus] || [];
  if (!allowedNext.includes(targetStatus)) {
    return {
      ok: false,
      error: `Cannot Transition Ticket From ${currentStatus} To ${targetStatus}`,
    };
  }

  const amount = roundMoney(ticket.amount);
  const requiresCoSign = amount >= DUAL_SIGNOFF_THRESHOLD;
  if (targetStatus === 'verified_signed' && requiresCoSign && coSignPinVerified !== true) {
    return {
      ok: false,
      error: 'Dual-Custody Manager PIN Verification Required For Amounts $1,000 Or More',
    };
  }

  const nowIso = new Date().toISOString();
  const cleanActor = String(actorName || 'Staff').trim().slice(0, 120) || 'Staff';
  const cleanCoSignActor = String(coSignActor || '').trim().slice(0, 120);
  const cleanNote = String(note || '').trim().slice(0, 300);

  const historyEntry = {
    at: nowIso,
    from: currentStatus,
    to: targetStatus,
    actor: cleanActor,
    ...(targetStatus === 'verified_signed' ? { co_sign_verified: Boolean(coSignPinVerified) } : {}),
    ...(cleanCoSignActor ? { co_sign_actor: cleanCoSignActor } : {}),
    ...(cleanNote ? { note: cleanNote } : {}),
  };

  const nextTicket = {
    ...ticket,
    status: targetStatus,
    requires_co_sign: requiresCoSign,
    co_sign_verified:
      targetStatus === 'verified_signed'
        ? Boolean(coSignPinVerified)
        : Boolean(ticket.co_sign_verified),
    co_sign_actor:
      targetStatus === 'verified_signed' && cleanCoSignActor
        ? cleanCoSignActor
        : (ticket.co_sign_actor || null),
    updated_at: nowIso,
    updated_by: cleanActor,
    ...(targetStatus === 'dispatched' ? { dispatched_at: nowIso, dispatched_by: cleanActor } : {}),
    ...(targetStatus === 'in_transit' ? { in_transit_at: nowIso, in_transit_by: cleanActor } : {}),
    ...(targetStatus === 'verified_signed' ? { verified_signed_at: nowIso, signed_by: cleanActor } : {}),
    ...(targetStatus === 'cancelled' ? { cancelled_at: nowIso, cancelled_by: cleanActor } : {}),
    history: [
      ...(Array.isArray(ticket.history) ? ticket.history : []),
      historyEntry,
    ],
  };

  return { ok: true, ticket: nextTicket };
}

// 2026-12-08 (wave 2): every wrong co-sign PIN is counted against the signed-in
// staff member's guess budget (src/lib/commander/pinGuessBudget.js). Before
// this a cashier session could try all 10,000 manager PINs here unthrottled.
// `staff` is the verified session row; `venueId` is already bound to it.
async function verifyCoSignManagerPin(supabase, venueId, pinCode, staff) {
  const cleanPin = String(pinCode || '').trim();
  if (!cleanPin) {
    return { verified: false, actorName: '', error: 'Manager PIN Is Required' };
  }

  const gate = await openPinGate(supabase, { staff, venueId, tag: 'cashier/fills' });
  if (gate.refusal) {
    return { verified: false, actorName: '', error: gate.refusal.message, refusal: gate.refusal };
  }
  const failed = async (message) => {
    const down = await gate.fail();
    return down
      ? { verified: false, actorName: '', error: down.message, refusal: down }
      : { verified: false, actorName: '', error: message };
  };

  const { data: staffId, error: rpcErr } = await supabase.rpc('fn_verify_staff_pin', {
    p_venue_id: String(venueId),
    p_pin: cleanPin,
  });

  if (rpcErr) {
    console.warn('[Cashier Fills] Co-sign PIN verification warning:', rpcErr.message || rpcErr);
    return { verified: false, actorName: '', error: 'Unable To Verify Manager PIN' };
  }

  if (!staffId) {
    return failed('Invalid Manager PIN');
  }

  const { data: coSignStaff, error: staffErr } = await supabase
    .from('commander_staff')
    .select('id, venue_id, role, is_active, display_name')
    .eq('id', staffId)
    .eq('is_active', true)
    .maybeSingle();

  if (staffErr) {
    console.warn('[Cashier Fills] Co-sign staff lookup warning:', staffErr.message || staffErr);
    return { verified: false, actorName: '', error: 'Unable To Verify Manager Role' };
  }

  if (!coSignStaff || String(coSignStaff.venue_id) !== String(venueId)) {
    return failed('Invalid Manager PIN For This Venue');
  }

  const role = String(coSignStaff.role || '').toLowerCase();
  if (!CO_SIGN_ALLOWED_ROLES.has(role)) {
    // A valid PIN of somebody who may not co-sign is a failure too.
    return failed('Dual-Custody Co-Sign Requires Owner, Manager, Or Admin PIN');
  }

  const actorName = coSignStaff.display_name || role.charAt(0).toUpperCase() + role.slice(1);
  return { verified: true, actorName, staffId: coSignStaff.id, error: null };
}

async function logFillAudit(supabase, { venueId, staff, action, ticket, metadata = {} }) {
  try {
    let staffId = null;
    let userId = staff?.user_id || null;
    if (staff?.id) {
      const { data: staffRow, error: staffLookupErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffLookupErr) {
        console.warn('[Cashier Fills] Staff audit lookup warning:', staffLookupErr.message || staffLookupErr);
      }
      if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: 'staff',
      action,
      action_category: normalizeAuditCategory('cashier'),
      target_type: 'chip_fill_ticket',
      target_id: String(ticket.id),
      metadata: {
        category_detail: 'cashier',
        ticket_number: ticket.ticket_number,
        ticket_type: ticket.ticket_type,
        table_number: ticket.table_number,
        seat_number: ticket.seat_number || null,
        amount: ticket.amount,
        status: ticket.status,
        co_sign_verified: Boolean(ticket.co_sign_verified),
        co_sign_actor: ticket.co_sign_actor || null,
        staff_role: staff?.role || 'staff',
        ...metadata,
      },
    });
    if (auditErr) {
      console.warn('[Cashier Fills] Audit log insert warning:', auditErr.message || auditErr);
    }
  } catch (err) {
    console.warn('[Cashier Fills] Audit log exception:', err?.message || err);
  }
}

// Auth: STAFF (GET via guardStaff, POST via guardWriteStaff + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff =
      req.method === 'GET'
        ? await guardStaff(req, res)
        : await guardWriteStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Chip Fills')) return;
    // Cage money asks for the second factor when the role's policy row is ON
    // (all Commander rows installed OFF; 2026-12-11, security lane X3).
    if (req.method !== 'GET' && !(await guardCageSecondFactor(req, res, staff))) return;

    const venue_id =
      (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Chip Fills')) return;

    const supabase = getSupabase();

    const { data: settingsRow, error: fetchErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venue_id)
      .maybeSingle();

    if (fetchErr) {
      console.warn('[Cashier Fills] Fetch settings error:', fetchErr.message || fetchErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Chip Fill Tickets' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const currentTcConfig =
      currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
        ? { ...currentDesk.tc_config }
        : {};
    const currentTickets = Array.isArray(currentTcConfig.chip_fills)
      ? currentTcConfig.chip_fills.map((t) => ({
          ...t,
          history: Array.isArray(t?.history) ? [...t.history] : [],
        }))
      : [];

    if (req.method === 'GET') {
      const statusFilter = String(req.query?.status || '').trim().toLowerCase();
      const typeFilter = String(req.query?.ticket_type || '').trim().toLowerCase();
      const tableFilter = req.query?.table_number ? Number(req.query.table_number) : null;

      const filtered = currentTickets
        .filter((t) => {
          if (statusFilter && statusFilter !== 'all' && String(t.status || '').toLowerCase() !== statusFilter) {
            return false;
          }
          if (typeFilter && typeFilter !== 'all' && String(t.ticket_type || '').toLowerCase() !== typeFilter) {
            return false;
          }
          if (Number.isFinite(tableFilter) && tableFilter > 0 && Number(t.table_number) !== tableFilter) {
            return false;
          }
          return true;
        })
        .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());

      return res.status(200).json({
        success: true,
        data: {
          tickets: filtered,
          all_count: currentTickets.length,
          dual_signoff_threshold: DUAL_SIGNOFF_THRESHOLD,
        },
      });
    }

    // POST — Create or Advance a Fill / Credit / Chip-Runner Ticket
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const {
      action,
      ticket_id,
      next_status,
      status: requestedStatus,
      ticket_type,
      table_number,
      seat_number,
      player_name,
      runner_name,
      amount,
      chips_breakdown,
      note,
      co_sign_pin,
    } = body;

    const actor = staff.display_name || staff.name || staff.email || 'Staff';
    const nowIso = new Date().toISOString();
    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';
    const cleanRunner = typeof runner_name === 'string' ? runner_name.trim().slice(0, 120) : '';
    const isAdvance = action === 'advance' || Boolean(ticket_id);

    let savedTicket = null;
    let nextTickets = [...currentTickets];
    let auditAction = 'chip_fill_created';

    if (isAdvance) {
      const targetId = String(ticket_id || '').trim();
      const targetStatus = String(next_status || requestedStatus || '').trim().toLowerCase();
      if (!targetId || !targetStatus) {
        return res.status(400).json({
          success: false,
          error: 'Ticket ID And Next Status Are Required',
        });
      }

      const idx = nextTickets.findIndex((t) => String(t.id) === targetId);
      if (idx < 0) {
        return res.status(404).json({ success: false, error: 'Fill Ticket Not Found' });
      }

      const existing = nextTickets[idx];
      const ticketAmount = roundMoney(existing.amount);
      let coSignPinVerified = false;
      let coSignActor = '';

      if (targetStatus === 'verified_signed' && ticketAmount >= DUAL_SIGNOFF_THRESHOLD) {
        if (co_sign_pin) {
          const pinResult = await verifyCoSignManagerPin(supabase, venue_id, co_sign_pin, staff);
          if (!pinResult.verified) {
            if (pinResult.refusal?.retryAfter) res.setHeader('Retry-After', pinResult.refusal.retryAfter);
            return res.status(pinResult.refusal ? pinResult.refusal.status : 403).json({
              success: false,
              error: pinResult.error || 'Dual-Custody Manager PIN Verification Failed',
              ...(pinResult.refusal ? { code: pinResult.refusal.code } : {}),
            });
          }
          // 2026-12-10 (lane CMD-C). Dual custody means two people. The PIN
          // only had to belong to an owner or manager, so the manager who
          // asked for a fill could co-sign it. The co-signer must be someone
          // other than the person who requested the ticket. Tickets written
          // before this change carry only the requester's name, so those are
          // compared by name. A correct PIN from the wrong person is not a
          // wrong PIN: it is refused without drawing on the PIN budget.
          const requesterId = existing.requested_by_id ? String(existing.requested_by_id) : '';
          const requesterName = String(existing.requested_by || '').trim().toLowerCase();
          const sameById = Boolean(requesterId) && String(pinResult.staffId) === requesterId;
          const sameByName = !requesterId && requesterName !== ''
            && requesterName === String(pinResult.actorName || '').trim().toLowerCase();
          if (sameById || sameByName) {
            return res.status(403).json({
              success: false,
              code: 'CO_SIGNER_IS_REQUESTER',
              error: 'The Co-Signer Must Be A Different Manager Or Owner Than The Person Who Requested This Ticket',
            });
          }
          coSignPinVerified = true;
          coSignActor = pinResult.actorName;
        }
      }

      const advanced = advanceFillTicket(existing, targetStatus, {
        actorName: actor,
        coSignPinVerified,
        coSignActor,
        note: cleanNote,
      });

      if (!advanced.ok) {
        return res.status(400).json({ success: false, error: advanced.error });
      }

      savedTicket = cleanRunner
        ? { ...advanced.ticket, runner_name: cleanRunner }
        : advanced.ticket;
      if (targetStatus === 'verified_signed') {
        savedTicket.authorized_by = coSignActor || actor;
      }
      nextTickets[idx] = savedTicket;
      auditAction = `chip_fill_${targetStatus}`;
    } else {
      const cleanType = String(ticket_type || 'table_fill').trim().toLowerCase();
      if (!VALID_TICKET_TYPES.includes(cleanType)) {
        return res.status(400).json({ success: false, error: 'Invalid Ticket Type' });
      }

      const parsedTable = parseInt(table_number, 10);
      if (!Number.isFinite(parsedTable) || parsedTable <= 0 || parsedTable > 500) {
        return res.status(400).json({ success: false, error: 'Valid Table Number Required' });
      }

      const parsedAmount = roundMoney(amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount < MIN_TICKET_AMOUNT || parsedAmount > MAX_TICKET_AMOUNT) {
        return res.status(400).json({
          success: false,
          error: 'Amount Must Be Between $0.01 And $500,000',
        });
      }

      const parsedSeat =
        seat_number !== undefined && seat_number !== null && String(seat_number).trim() !== ''
          ? parseInt(seat_number, 10)
          : null;
      const cleanPlayer = typeof player_name === 'string' ? player_name.trim().slice(0, 120) : '';
      const cleanBreakdown = sanitizeBreakdown(chips_breakdown);

      const previousDealer = cleanType === 'table_credit'
        ? await readPreviousCreditDealer(supabase, venue_id, parsedTable, new Date(nowIso)) : null;
      if (cleanType === 'table_credit' && !previousDealer) {
        return res.status(409).json({
          success: false, code: 'PREVIOUS_DEALER_UNCONFIRMED',
          error: 'Record The Previous Dealer Rotation For This Table Before Creating A Table Credit',
        });
      }

      savedTicket = {
        id: crypto.randomUUID(),
        ticket_number: buildTicketNumber(cleanType),
        venue_id,
        ticket_type: cleanType,
        ...(previousDealer ? { receipt_previous_dealer: previousDealer } : {}),
        table_number: parsedTable,
        seat_number: Number.isFinite(parsedSeat) && parsedSeat > 0 ? parsedSeat : null,
        player_name: cleanPlayer || null,
        runner_name: cleanRunner || null,
        amount: parsedAmount,
        chips_breakdown: cleanBreakdown,
        note: cleanNote || '',
        status: 'requested',
        requires_co_sign: parsedAmount >= DUAL_SIGNOFF_THRESHOLD,
        co_sign_verified: false,
        co_sign_actor: null,
        requested_by: actor,
        requested_by_id: staff.id || null,
        created_at: nowIso,
        updated_at: nowIso,
        updated_by: actor,
        history: [
          {
            at: nowIso,
            from: null,
            to: 'requested',
            actor,
            ...(cleanNote ? { note: cleanNote } : {}),
          },
        ],
      };

      nextTickets = [savedTicket, ...nextTickets].slice(0, MAX_STORED_TICKETS);
      auditAction = `chip_fill_requested_${cleanType}`;
    }

    // 2026-12-10 (lanes CMD-C, CMD-RPC): patch tc_config.chip_fills only,
    // and only onto the version that was read (the list was computed from
    // it). See deskCustomizationWrite.js. A lost race writes nothing.
    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId: venue_id,
      readRow: settingsRow || null,
      path: ['tc_config', 'chip_fills'],
      value: nextTickets,
      updatedBy: staff.id || null,
    });
    if (saved.conflict) {
      return res.status(409).json(DESK_CONFLICT_BODY);
    }
    const upsertErr = saved.error || null;

    if (upsertErr) {
      console.warn('[Cashier Fills] Upsert settings error:', upsertErr.message || upsertErr);
      return res.status(500).json({ success: false, error: 'Failed To Save Chip Fill Ticket' });
    }

    await logFillAudit(supabase, {
      venueId: venue_id,
      staff,
      action: auditAction,
      ticket: savedTicket,
      metadata: {
        actor_name: actor,
        runner_name: savedTicket.runner_name || null,
        note: cleanNote || null,
      },
    });

    const sortedTickets = [...nextTickets].sort(
      (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
    );

    return res.status(200).json({
      success: true,
      data: {
        ticket: savedTicket,
        tickets: sortedTickets,
        dual_signoff_threshold: DUAL_SIGNOFF_THRESHOLD,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (loggingErr) {
      console.warn('[Cashier Fills] Report error failed:', loggingErr?.message || loggingErr);
    }
    console.warn('[API Error] Cashier Fills:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
