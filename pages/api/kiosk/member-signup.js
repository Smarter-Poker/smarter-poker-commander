/**
 * Kiosk New Member Self Sign-Up - POST /api/commander/kiosk/member-signup
 * (QA wave 2 A21, 2026-12-07)
 *
 * Body: { venue_id, first_name, last_name, phone, email?, consent: true }
 * The kiosk's New Member button only said "Please See Our Staff". A player
 * can now register themselves: this creates a player record in the room with
 * NO membership (tier standard, membership_active false, no time, no comps).
 * Buying a membership or time stays at the desk.
 *
 * Auth: STAFF (the kiosk device's staff session, as every kiosk route).
 * A name, phone or email already registered in the room is not duplicated
 * and nothing about the existing record is returned to the kiosk screen.
 */
import crypto from 'crypto';
import { kioskMembershipNeedsPayment } from '../../../src/lib/commander/kioskMembership';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('kiosk/member-signup');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function escapeIlike(v) {
  return String(v).replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Validates and normalizes the form. Returns { value } or { error }. Exported for tests. */
export function validateKioskSignup(body) {
  const b = body && typeof body === 'object' ? body : {};
  const first = String(b.first_name || '').trim().slice(0, 60);
  const last = String(b.last_name || '').trim().slice(0, 60);
  const digits = String(b.phone || '').replace(/\D/g, '');
  const phone = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  const email = String(b.email || '').trim().slice(0, 200);
  if (!first || !last) return { error: 'First And Last Name Are Required' };
  if (phone.length !== 10) return { error: 'Enter A 10-Digit Mobile Phone Number' };
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Enter A Valid Email Address Or Leave It Blank' };
  if (b.consent !== true) return { error: 'Please Accept The Terms To Register' };
  return { value: { first, last, phone, email: email || null } };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;

    const venueId = Number(req.body?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Venue Is Required' } });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const { value, error } = validateKioskSignup(req.body);
    if (error) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: error } });

    const sb = getSupabase();
    // 2026-12-10 route audit (CMD-D): the typed email was written into a
    // PostgREST `or` filter string. An address may contain commas and
    // brackets, so a kiosk user could add conditions of their own on any
    // member column whose name has no underscore (`a@b.co,address.like.10*`) and read the
    // answer from "already registered" or not. Each value is now its own
    // parameter; nothing typed at the kiosk reaches a filter string.
    const none = Promise.resolve({ data: [], error: null });
    const [{ data: byPhone, error: pErr }, { data: byEmail, error: eErr }, { data: byName, error: nErr }] = await Promise.all([
      sb.from('commander_members').select('id').eq('venue_id', venueId).ilike('phone', `%${value.phone}%`).limit(1),
      value.email
        ? sb.from('commander_members').select('id').eq('venue_id', venueId).ilike('email', escapeIlike(value.email)).limit(1)
        : none,
      sb.from('commander_members').select('id').eq('venue_id', venueId)
        .ilike('first_name', escapeIlike(value.first)).ilike('last_name', escapeIlike(value.last)).limit(1),
    ]);
    if (pErr) throw pErr;
    if (eErr) throw eErr;
    if (nErr) throw nErr;
    if ((byPhone && byPhone.length) || (byEmail && byEmail.length) || (byName && byName.length)) {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_REGISTERED', message: 'You Are Already Registered Here. Scan Your Card Or See The Front Desk.' },
      });
    }

    const { data: venue, error: venueErr } = await sb.from('poker_venues').select('name,venue_type').eq('id', venueId).maybeSingle();
    if (venueErr) throw venueErr;
    if (!venue) return res.status(404).json({ success: false, error: { code: 'VENUE_NOT_FOUND', message: 'Venue Not Found' } });
    const paymentRequired = kioskMembershipNeedsPayment(venue.venue_type);
    const prefix = String(venue?.name || 'CLUB').replace(/[^A-Za-z]/g, '').substring(0, 4).toUpperCase() || 'CLUB';
    const { count, error: countErr } = await sb.from('commander_members').select('id', { count: 'exact', head: true }).eq('venue_id', venueId);
    if (countErr) throw countErr;
    const nowIso = new Date().toISOString();
    const row = {
      venue_id: venueId,
      qr_code: `CMD-${venueId}-${crypto.randomUUID().split('-')[0]}`,
      first_name: value.first,
      last_name: value.last,
      phone: value.phone,
      email: value.email,
      membership_tier: 'standard',
      membership_status: paymentRequired ? 'expired' : 'active',
      membership_active: !paymentRequired,
      time_balance_minutes: 0,
      notes: `[Kiosk Self Sign-Up ${nowIso}] Accepted Room Terms And Player Notices At The Kiosk. Optional Promotions: ${req.body.promotions === true ? 'Opted In' : 'Not Requested'}.`,
    };

    let member = null;
    for (let attempt = 0; attempt < 5 && !member; attempt++) {
      row.member_number = attempt < 3
        ? `${prefix}-${String((count || 0) + 1 + attempt).padStart(5, '0')}`
        : `${prefix}-${crypto.randomUUID().split('-')[0].slice(0, 6).toUpperCase()}`;
      const { data, error: insErr } = await sb.from('commander_members').insert(row)
        .select('id, first_name, last_name, member_number, qr_code, membership_status, membership_active, created_at').maybeSingle();
      if (insErr && String(insErr.code) !== '23505') throw insErr;
      member = data || null;
    }
    if (!member) return res.status(500).json({ success: false, error: { code: 'INSERT_FAILED', message: 'Could Not Register. Please See The Front Desk.' } });

    return res.status(201).json({ success: true, data: { member, membership_payment_required: paymentRequired } });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[kiosk/member-signup] report failed'); }
    console.warn('[kiosk/member-signup] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Could Not Register. Please See The Front Desk.' } });
  }
}
