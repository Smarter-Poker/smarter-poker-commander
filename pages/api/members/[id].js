/**
 * Commander Member Detail API - Get, Update, Delete
 * GET: Fetch single member by ID
 * PUT: Update member fields (coerces empty DATE strings to null, validates status & dates)
 * DELETE: Deactivate member (soft delete -> suspended)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import * as commanderAuth from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { isDateKey } from '../../../src/lib/commander/businessDate';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { hasRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { memberRowFor, maySeeMemberIdDocuments, MEMBER_ID_DOCUMENT_FIELDS } from '../../../src/lib/commander/memberPrivacy';

const { guardStaff } = commanderAuth;
const MANAGER_ROLES = new Set(['owner', 'manager']);
// 2026-12-10 route audit: prepaid time and the membership end date are things
// a member pays for. Setting the balance outright already needed a manager,
// but `time_balance_delta` (up to 100,000 minutes) and `membership_expires`
// were open to every staff session, a dealer's or a brush's included. The
// screens that send them (cashier, member page) already limit them to these
// roles, so the route now does too. The role checked is the person who
// approved (PIN override) when there is one, as for the cage.
const PAID_FIELD_ROLES = CASHIER_VIEW_ROLES;
const BALANCE_FIELDS = new Set([
  'time_balance_minutes',
  'comp_balance',
  'comp_lifetime_earned',
  'comp_lifetime_redeemed',
]);
const MAX_BALANCE_VALUE = 1000000;

async function resolveVerifiedActor(req, terminalStaff) {
  const rawOverride = req.headers?.['x-staff-override'] || req.body?.override_staff_session;
  if (!rawOverride) {
    return { staff: terminalStaff, overrideUsed: false };
  }
  if (typeof commanderAuth.verifyStaffSession !== 'function') {
    return { error: { status: 403, message: 'Staff Override Verification Unavailable' } };
  }
  const serialized = typeof rawOverride === 'string' ? rawOverride : JSON.stringify(rawOverride);
  const verified = await commanderAuth.verifyStaffSession({ headers: { 'x-staff-session': serialized } });
  if (!verified?.staff) {
    return { error: { status: 403, message: 'Invalid Or Expired Staff Override Session' } };
  }
  if (terminalStaff && terminalStaff !== true
      && terminalStaff.venue_id !== undefined && terminalStaff.venue_id !== null
      && String(verified.staff.venue_id) !== String(terminalStaff.venue_id)) {
    return { error: { status: 403, message: 'Override Staff Is Not Authorized For This Venue' } };
  }
  return { staff: verified.staff, overrideUsed: true };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('members/[id]');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const DATE_FIELDS = new Set(['date_of_birth', 'id_expiry', 'membership_expires']);
const NULLABLE_TEXT_FIELDS = new Set(['email', 'phone', 'id_number', 'id_state', 'notes', 'photo_url']);
const VALID_STATUSES = new Set(['active', 'suspended', 'expired', 'banned']);

function coerceDateValue(raw) {
  if (raw === null) return { ok: true, value: null };
  const s = String(raw).trim();
  if (!s) return { ok: true, value: null };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return isDateKey(s) ? { ok: true, value: s } : { ok: false };
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? { ok: false } : { ok: true, value: s };
}

export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _authResult = await guardStaff(req, res);
    if (!_authResult) return;

    res.setHeader('Cache-Control', 'private, no-store');

    const { id } = req.query;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Member ID Is Required' });
    }

    // Venue ownership: the member must belong to the caller's venue.
    const { data: owner, error: ownerErr } = await getSupabase()
      .from('commander_members')
      .select('id, venue_id, time_balance_minutes, date_of_birth, id_number')
      .eq('id', id)
      .maybeSingle();

    if (ownerErr) {
      console.warn('Member lookup error:', ownerErr);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }

    if (!owner) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }

    if (denyCrossVenue(res, _authResult, owner, 'Member')) {
      return;
    }

    if (req.method === 'GET') {
      return handleGet(req, res, id, _authResult);
    } else if (req.method === 'PUT') {
      return handleUpdate(req, res, id, owner, _authResult);
    } else if (req.method === 'DELETE') {
      return handleDelete(req, res, id, owner, _authResult);
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, id, staff) {
  const { data: member, error } = await getSupabase()
    .from('commander_members')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error || !member) {
    return res.status(404).json({ success: false, error: 'Member Not Found' });
  }

  return res.status(200).json({ success: true, data: { member: memberRowFor(staff, member) } });
}

async function handleUpdate(req, res, id, existingMember, terminalStaff) {
  const resolvedActor = await resolveVerifiedActor(req, terminalStaff);
  if (resolvedActor.error) {
    return res.status(resolvedActor.error.status).json({ success: false, error: resolvedActor.error.message });
  }
  const actorStaff = resolvedActor.staff;
  const actorRole = String(actorStaff?.role || '').toLowerCase();
  const isManagerActor = MANAGER_ROLES.has(actorRole);

  const allowedFields = [
    'first_name', 'last_name', 'email', 'phone', 'date_of_birth',
    'id_type', 'id_number', 'id_state', 'id_expiry',
    'photo_url', 'address', 'membership_tier', 'membership_status',
    'membership_expires', 'notes', 'time_balance_minutes',
    'comp_balance', 'comp_lifetime_earned', 'comp_lifetime_redeemed',
  ];

  const body = req.body || {};
  const updates = {};

  if ((body.time_balance_delta !== undefined || body.membership_expires !== undefined)
    && !hasRole(actorStaff, PAID_FIELD_ROLES)) {
    return res.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      error: 'Changing Prepaid Time Or The Membership End Date Is Not Available For Your Role',
    });
  }

  // A session that is not sent the ID-document fields (memberPrivacy.js) may
  // not write them either: its form holds blanks for them, and saving a blank
  // would erase what the desk recorded. The rest of its save goes through.
  const idDocsWritable = maySeeMemberIdDocuments(terminalStaff);

  for (const field of allowedFields) {
    if (body[field] === undefined) continue;
    if (!idDocsWritable && MEMBER_ID_DOCUMENT_FIELDS.includes(field)) continue;

    if (BALANCE_FIELDS.has(field)) {
      if (!isManagerActor) {
        return res.status(403).json({
          success: false,
          error: 'Manager Role Required To Modify Member Balances Directly',
        });
      }
      const numVal = Number(body[field]);
      if (!Number.isFinite(numVal) || numVal < 0 || numVal > MAX_BALANCE_VALUE) {
        return res.status(400).json({ success: false, error: 'Invalid Balance Value' });
      }
      updates[field] = field === 'time_balance_minutes'
        ? Math.round(numVal)
        : Math.round(numVal * 100) / 100;
      continue;
    }

    if (DATE_FIELDS.has(field)) {
      const coerced = coerceDateValue(body[field]);
      if (!coerced.ok) {
        return res.status(400).json({ success: false, error: 'Invalid Date Format' });
      }
      updates[field] = coerced.value;
    } else if (field === 'membership_status') {
      const statusVal = String(body[field] || '').trim().toLowerCase();
      if (!VALID_STATUSES.has(statusVal)) {
        return res.status(400).json({ success: false, error: 'Invalid Membership Status' });
      }
      updates[field] = statusVal;
    } else if (NULLABLE_TEXT_FIELDS.has(field)) {
      if (body[field] === null) {
        updates[field] = null;
      } else {
        const trimmed = String(body[field]).trim();
        if (field === 'email' && trimmed !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
          return res.status(400).json({ success: false, error: 'Invalid Email Address' });
        }
        updates[field] = trimmed === '' ? null : trimmed;
      }
    } else if (field === 'first_name' || field === 'last_name') {
      const trimmed = String(body[field] || '').trim();
      if (!trimmed) {
        return res.status(400).json({ success: false, error: 'First Name And Last Name Cannot Be Empty' });
      }
      updates[field] = trimmed;
    } else {
      updates[field] = body[field];
    }
  }

  // Optional additive time delta so concurrent edits don't stomp balances
  if (body.time_balance_delta !== undefined) {
    const delta = Number(body.time_balance_delta);
    if (!Number.isFinite(delta) || Math.abs(delta) > 100000) {
      return res.status(400).json({ success: false, error: 'Invalid Time Balance Adjustment' });
    }
    updates.time_balance_minutes = Math.max(0, Math.round((existingMember?.time_balance_minutes || 0) + delta));
  }

  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ success: false, error: 'No Fields To Update' });
  }

  const nowIso = new Date().toISOString();
  updates.updated_at = nowIso;
  // Derive editor attribution strictly from verified staff/override session (never raw req.body)
  updates.last_edited_by = actorStaff?.display_name || 'Staff';
  updates.last_edited_by_staff_id = actorStaff?.id || null;
  updates.last_edited_at = nowIso;

  const { data: member, error } = await getSupabase()
    .from('commander_members')
    .update(updates)
    .eq('id', id)
    .eq('venue_id', existingMember.venue_id)
    .select()
    .maybeSingle();

  if (error) {
    console.warn('Member update error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }

  return res.status(200).json({ success: true, data: { member: memberRowFor(terminalStaff, member) } });
}

async function handleDelete(req, res, id, existingMember, staff) {
  // 2026-12-10 route audit (CMD-B): this suspends the member (they can no
  // longer check in, buy time or be issued comps) and answered any staff
  // session. No screen sends it today; the Members pages are open to owner,
  // manager, dual rate, floor and cashier, so those are the roles it answers.
  if (!hasRole(staff, CASHIER_VIEW_ROLES)) {
    return res.status(403).json({ success: false, error: 'Suspending A Member Is Not Available For Your Role' });
  }
  const { data: member, error } = await getSupabase()
    .from('commander_members')
    .update({
      membership_status: 'suspended',
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('venue_id', existingMember.venue_id)
    .select()
    .maybeSingle();

  if (error) {
    console.warn('Member delete error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }

  return res.status(200).json({ success: true, data: { member: memberRowFor(staff, member) } });
}
