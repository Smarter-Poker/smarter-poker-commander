import { createClient } from '../../../src/lib/supabaseServerClient';
import {
  guardUser,
  invalidateCommanderStaffCache,
  verifyManagerSession,
} from '../../../src/lib/commander/auth';
import { readSessionCookieFromHeader, verifyPinSession } from '../../../src/lib/auth/pinSession.js';
import { AuditActions, logAction } from '../../../src/lib/commander/audit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isSettableStaffPin, STAFF_PIN_SET_MESSAGE } from '../../../src/lib/commander/staffPinRules';

const fail = (res, status, error) => res.status(status).json({ success: false, error });

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', ['GET', 'POST']);
    return fail(res, 405, 'Method Not Allowed');
  }
  if (!applyRateLimit(req, res, req.method === 'POST' ? LIMITS.auth : LIMITS.read)) return;

  const user = await guardUser(req, res);
  if (!user) return;
  const pinSession = await verifyPinSession(readSessionCookieFromHeader(req.headers.cookie));
  if (pinSession?.userId !== user.id) return fail(res, 401, 'Verify Your Commander Admin PIN To Continue');

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const venueId = req.method === 'POST' ? body.venueId : null;
  if (req.method === 'POST' && (!Number.isSafeInteger(venueId) || venueId <= 0)) {
    return fail(res, 400, 'Select A Club');
  }
  const session = await verifyManagerSession(req, venueId);
  if (session.error || session.staff.role !== 'owner') {
    return fail(res, 403, 'Select A Club That You Own');
  }

  try {
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, requireServiceRoleKey('admin/owner-staff-pin'));
    const currentVenue = Number(session.staff.venue_id);
    // The platform sign-in, Admin PIN cookie, signed club selection and
    // active staff record must all describe the same owner.
    const ownerFilters = (query) => query.eq('id', session.staff.id)
      .eq('venue_id', currentVenue)
      .eq('role', 'owner')
      .eq('is_active', true)
      .or(`user_id.eq.${user.id},linked_user_id.eq.${user.id}`);
    const staff = () => db.from('commander_staff');
    const [{ data: owner, error }, { data: subscription, error: subscriptionError }] = await Promise.all([
      ownerFilters(staff().select('id')).maybeSingle(),
      db.from('commander_subscriptions').select('owner_id').eq('venue_id', currentVenue)
        .in('status', ['active', 'trialing']).maybeSingle(),
    ]);
    if (error || subscriptionError) return fail(res, 503, 'Could Not Verify Owner Staff Profile');
    if (!owner || subscription?.owner_id !== user.id) return fail(res, 403, 'This Staff Profile Does Not Belong To You');

    if (req.method === 'GET') {
      const [{ data: eligible, error: eligibilityError }, { data: venue, error: venueError }] = await Promise.all([
        ownerFilters(staff().select('id')).is('pin_hash', null).is('pin_code', null).maybeSingle(),
        db.from('poker_venues').select('name').eq('id', currentVenue).eq('commander_enabled', true).maybeSingle(),
      ]);
      if (eligibilityError || venueError || !venue) return fail(res, 503, 'Could Not Confirm Club PIN Setup');
      return res.status(200).json({
        success: true,
        data: { venueId: currentVenue, venueName: venue.name, canEnroll: Boolean(eligible) },
      });
    }

    const { pin } = body;
    if (typeof pin !== 'string' || !isSettableStaffPin(pin)) return fail(res, 400, STAFF_PIN_SET_MESSAGE);
    const { data: taken, error: checkError } = await db.rpc('fn_staff_pin_taken', {
      p_venue_id: String(currentVenue), p_pin: pin.trim(), p_exclude_id: owner.id,
    });
    if (checkError) return fail(res, 503, 'Could Not Check PIN Availability');
    if (taken) return fail(res, 409, 'This Staff PIN Is Already In Use At Your Club');

    // Keep the existing hashing trigger and refuse to overwrite an enrolled PIN
    // even if a different request enrolled it after the page was opened.
    const { data: enrolled, error: enrollError } = await ownerFilters(staff().update({ pin_code: pin.trim() }))
      .is('pin_hash', null).is('pin_code', null)
      .select('id').maybeSingle();
    if (enrollError) return fail(res, 503, 'Could Not Save The Staff PIN');
    if (!enrolled) return fail(res, 409, 'Staff PIN Already Set Or The Owner Profile Changed');

    invalidateCommanderStaffCache({
      staffId: owner.id,
      userId: user.id,
      venueId: currentVenue,
    });

    await logAction(AuditActions.STAFF_UPDATE, {
      venueId: currentVenue, userId: user.id, staffId: owner.id, targetId: owner.id, targetType: 'commander_staff',
      changes: { pin_code: '[REDACTED]', reason: 'owner_first_staff_pin' },
      req: {
        headers: {
          'x-forwarded-for': req.headers['x-forwarded-for'],
          'user-agent': req.headers['user-agent'],
          'x-request-id': req.headers['x-request-id'],
        },
        socket: { remoteAddress: req.socket?.remoteAddress },
      },
    });
    return res.status(200).json({ success: true, data: { venueId: currentVenue, canEnroll: false } });
  } catch {
    return fail(res, 503, 'Could Not Complete Staff PIN Setup');
  }
}
