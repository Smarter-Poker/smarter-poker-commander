/**
 * Commander Member Detail API - Get, Update, Delete
 * GET: Fetch single member by ID
 * PUT: Update member fields (coerces empty DATE strings to null, validates status & dates)
 * DELETE: Deactivate member (soft delete -> suspended)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { isDateKey } from '../../../src/lib/commander/businessDate';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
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
    const { data: owner } = await getSupabase()
      .from('commander_members')
      .select('id, venue_id, time_balance_minutes, date_of_birth, id_number')
      .eq('id', id)
      .maybeSingle();

    if (!owner) {
      return res.status(404).json({ success: false, error: 'Member Not Found' });
    }

    if (_authResult.venue_id !== undefined && _authResult.venue_id !== null
        && String(owner.venue_id) !== String(_authResult.venue_id)) {
      return res.status(403).json({ success: false, error: 'You Are Not Staff At This Venue' });
    }

    if (req.method === 'GET') {
      return handleGet(req, res, id);
    } else if (req.method === 'PUT') {
      return handleUpdate(req, res, id, owner);
    } else if (req.method === 'DELETE') {
      return handleDelete(req, res, id);
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, id) {
  const { data: member, error } = await getSupabase()
    .from('commander_members')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error || !member) {
    return res.status(404).json({ success: false, error: 'Member Not Found' });
  }

  return res.status(200).json({ success: true, data: { member } });
}

async function handleUpdate(req, res, id, existingMember) {
  const allowedFields = [
    'first_name', 'last_name', 'email', 'phone', 'date_of_birth',
    'id_type', 'id_number', 'id_state', 'id_expiry',
    'photo_url', 'address', 'membership_tier', 'membership_status',
    'membership_expires', 'notes', 'time_balance_minutes',
    'comp_balance', 'comp_lifetime_earned', 'comp_lifetime_redeemed',
    'last_edited_by', 'last_edited_by_staff_id', 'last_edited_at',
  ];

  const body = req.body || {};
  const updates = {};

  for (const field of allowedFields) {
    if (body[field] === undefined) continue;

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
    if (!Number.isFinite(delta)) {
      return res.status(400).json({ success: false, error: 'Invalid Time Balance Adjustment' });
    }
    updates.time_balance_minutes = Math.max(0, Math.round((existingMember?.time_balance_minutes || 0) + delta));
  }

  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ success: false, error: 'No Fields To Update' });
  }

  updates.updated_at = new Date().toISOString();

  const { data: member, error } = await getSupabase()
    .from('commander_members')
    .update(updates)
    .eq('id', id)
    .select()
    .maybeSingle();

  if (error) {
    console.warn('Member update error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }

  return res.status(200).json({ success: true, data: { member } });
}

async function handleDelete(req, res, id) {
  const { data: member, error } = await getSupabase()
    .from('commander_members')
    .update({
      membership_status: 'suspended',
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select()
    .maybeSingle();

  if (error) {
    console.warn('Member delete error:', error);
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }

  return res.status(200).json({ success: true, data: { member } });
}
