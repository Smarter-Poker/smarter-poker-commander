/**
 * Book Dealer API
 * POST /api/commander/marketplace/dealers/[id]/book - Request to book a freelance dealer
 */
import { createClient } from '../../../../../src/lib/supabaseServerClient';
import { guardWriteStaff } from '../../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../src/lib/apiErrorHandler';
import { isSeedListing } from '../../../../../src/lib/commander/marketplaceSeed';
import { requireServiceRoleKey } from '../../../../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole } from '../../../../../src/lib/commander/roleGuard';

const MARKETPLACE_BOOK_ROLES = ['owner', 'manager', 'floor', 'gm', 'admin', 'dualrate'];

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('marketplace/dealers/[id]/book');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF_WRITE - requires a signed staff session (owner/manager/floor)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const staff = await guardWriteStaff(req, res);
    if (!staff) return;

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only POST Allowed' }
      });
    }

    if (denyUnlessRole(res, staff, MARKETPLACE_BOOK_ROLES, 'Booking A Dealer')) return;

    const { id } = req.query;

    try {
      const { venue_id, date, start_time, hours, notes } = req.body || {};

      if (venue_id !== undefined && venue_id !== null && venue_id !== '') {
        if (denyCrossVenue(res, staff, { venue_id }, 'Dealer Booking')) return;
      }

      if (!date) {
        return res.status(400).json({
          success: false,
          error: { code: 'MISSING_FIELDS', message: 'Date Is Required' }
        });
      }

      // Get dealer listing
      const { data: dealer, error: dealerError } = await getSupabase()
        .from('commander_dealer_marketplace')
        .select('*')
        .eq('id', id)
        .eq('status', 'active')
        .maybeSingle();

      if (dealerError || !dealer || isSeedListing(dealer.id)) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Dealer Not Found Or Unavailable' }
        });
      }

      const rawHours = Number(hours);
      const bookedHours = Number.isFinite(rawHours) ? Math.min(12, Math.max(1, Math.round(rawHours))) : 1;
      const hourlyRate = dealer.hourly_rate != null ? Number(dealer.hourly_rate) : null;
      const total = hourlyRate != null ? hourlyRate * bookedHours : null;
      const requestedBy = staff.user_id || staff.linked_user_id || staff.id || null;
      const bookingVenueId = staff.venue_id;

      // MK-P0-3: Persist start_time into notes cleanly so shift start time is never silently discarded
      const cleanStartTime = start_time ? String(start_time).trim() : '';
      const cleanNotes = notes ? String(notes).trim() : '';
      const persistedNotes = cleanStartTime
        ? (cleanNotes ? `Start Time: ${cleanStartTime} | ${cleanNotes}` : `Start Time: ${cleanStartTime}`)
        : (cleanNotes || null);

      const { data: booking, error: bookingError } = await getSupabase()
        .from('commander_dealer_bookings')
        .insert({
          venue_id: bookingVenueId,
          dealer_marketplace_id: id,
          dealer_name: dealer.name,
          requested_date: date,
          hours: bookedHours,
          hourly_rate: hourlyRate,
          total,
          notes: persistedNotes,
          requested_by: requestedBy,
          status: 'requested'
        })
        .select()
        .maybeSingle();

      if (bookingError) {
        console.warn('Dealer booking error:', bookingError);
        return res.status(500).json({
          success: false,
          error: { code: 'SERVER_ERROR', message: 'Failed To Send Booking Request' }
        });
      }

      // Best-effort notification to the dealer (non-fatal)
      // Only the account that listed this dealer is notified (D-12).
      if (dealer.dealer_id && !isSeedListing(dealer.id)) {
        const { error: notifError } = await getSupabase()
          .from('commander_notifications')
          .insert({
            venue_id: bookingVenueId,
            player_id: dealer.dealer_id,
            notification_type: 'custom', // 'dealer_booking_request' is not an allowed type; kept in metadata.kind
            channel: 'in_app',
            title: 'New Booking Request',
            message: `A venue wants to book you for ${bookedHours} hour${bookedHours > 1 ? 's' : ''} on ${date}${cleanStartTime ? ` at ${cleanStartTime}` : ''}`,
            metadata: {
              kind: 'dealer_booking_request',
              booking_id: booking?.id,
              dealer_marketplace_id: id,
              venue_id: bookingVenueId,
              requested_date: date,
              start_time: cleanStartTime || null,
              hours: bookedHours,
              notes: cleanNotes || null
            },
            status: 'sent'
          });

        if (notifError) {
          console.warn('Notification error:', notifError);
        }
      }

      return res.status(200).json({
        success: true,
        data: {
          booking: booking || null,
          message: 'Booking Request Sent To Dealer',
          dealer_name: dealer.name,
          start_time: cleanStartTime || null,
          hours: bookedHours,
          estimated_cost: total
        }
      });
    } catch (error) {
      console.warn('Book dealer error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Send Booking Request' }
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
