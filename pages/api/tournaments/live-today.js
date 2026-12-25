/**
 * Tournaments The Cage Can Work On Today (read only)
 * GET /api/commander/tournaments/live-today?venue_id=<venue>
 *
 * In play now, starting on the room's current business day, or finished with a
 * prize still owed. The rules are src/lib/commander/liveTournaments.js.
 *
 * Response: { success, data: { business_date, tournaments: [row + play_level,
 *   registration_open, registration_message, rebuy_open, reentry_open,
 *   unpaid_prizes (null when prizes could not be read), just_busted, buy_back_closes],
 *   table_cash, room_printer { online, waiting }, receipt_copies } }
 */
import { readCashierFloor } from '../../../src/lib/commander/cashierFloor';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { businessDateKey, businessDayRange } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { isLiveToday, liveTournamentRows, LIVE_CARRY_MS } from '../../../src/lib/commander/liveTournaments';

const MAX_ROWS = 200;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/live-today');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF - any verified staff session, own venue only.
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const venueId = (Array.isArray(req.query.venue_id) ? req.query.venue_id[0] : req.query.venue_id) ?? staff.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'venue_id Is Required' } });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Tournaments')) return;

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venueId);
    const businessDate = businessDateKey(new Date(), timeZone, rolloverHour);
    const range = businessDayRange(businessDate, timeZone, rolloverHour);
    const day = { dayStart: Date.parse(range.start), dayEnd: Date.parse(range.end) };

    const events = () => getSupabase().from('commander_tournaments').select('*').eq('venue_id', venueId);
    const reads = await Promise.all([
      events().in('status', ['running', 'paused']).order('scheduled_start', { ascending: false }).limit(MAX_ROWS),
      events().in('status', ['scheduled', 'registration']).gte('scheduled_start', range.start).lt('scheduled_start', range.end)
        .order('scheduled_start', { ascending: true }).limit(MAX_ROWS),
      events().eq('status', 'completed').gte('ended_at', new Date(day.dayStart - LIVE_CARRY_MS).toISOString())
        .order('ended_at', { ascending: false }).limit(MAX_ROWS),
    ]);
    const failed = reads.find((read) => read.error)?.error;
    if (failed) {
      console.error('[tournaments/live-today] read failed:', failed.message || failed);
      return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Could Not Load Live Tournaments' } });
    }
    const rows = reads.flatMap((read) => read.data || []).filter((t) => isLiveToday(t, day));

    // Prizes are a badge: when they cannot be read the events are still answered, with null.
    let payouts = new Map();
    if (rows.length > 0) {
      const { data, error } = await getSupabase()
        .from('commander_tournament_entries')
        .select('id, tournament_id, status, payout_amount, payout_status, paid_at')
        .in('tournament_id', rows.map((t) => t.id))
        .gt('payout_amount', 0)
        .limit(1000);
      if (error) {
        console.error('[tournaments/live-today] prize read failed:', error.message || error);
        payouts = null;
      } else {
        for (const entry of data || []) {
          const id = String(entry.tournament_id);
          if (!payouts.has(id)) payouts.set(id, []);
          payouts.get(id).push(entry);
        }
      }
    }

    const [floor, settings] = await Promise.all([
      readCashierFloor(getSupabase(), venueId, rows),
      getSupabase().from('commander_venue_settings').select('receipt_copies:desk_customization->receipt_copies').eq('venue_id', venueId).maybeSingle(),
    ]);
    if (settings.error) console.error('[tournaments/live-today] settings read failed:', settings.error.message || settings.error);
    const tournaments = liveTournamentRows(rows, payouts, day).map((t) => ({ ...t, just_busted: floor.busted[t.id] || [], buy_back_closes: floor.closes[t.id] || null }));
    return res.status(200).json({ success: true, data: {
      business_date: businessDate, tournaments, table_cash: floor.table_cash, room_printer: floor.room_printer, receipt_copies: settings.data?.receipt_copies ?? null,
    } });
  } catch (err) {
    try { reportApiError(err, req); } catch (loggingErr) { console.warn('[App] Handled exception:', loggingErr?.message || loggingErr); }
    console.error('[tournaments/live-today]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
