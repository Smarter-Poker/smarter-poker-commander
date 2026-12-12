/**
 * Promotions Now (2026-12-11, lane 3)
 * GET /api/commander/promotions/now?venue_id=...
 *
 * One read for the panel at the top of the Promotions page: what is running
 * right now (promotions whose dates, weekdays and hours are open, the high
 * hand leader and when its period ends, live jackpot amounts) and what needs
 * a person (hands to verify, verified hands with a prize to pay, awards to
 * approve or pay, drawings due, a high-hand period ending within ten minutes
 * or already ended and Ready To Award). Everything is computed on read;
 * nothing is written. Each item says which action it needs; the page enables
 * the button only for a role allowed that action (promotionRoles.js) and runs
 * the existing route behind its existing confirm.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { businessDateKey, businessDayStartISO } from '../../../src/lib/commander/businessDate';
import { resolveHighHandIntervalStart, isPaidHighHand } from '../../../src/lib/commander/highHandInterval';
import { annotateRunningNow } from '../../../src/lib/commander/promotionSchedule';
import { canDo, promotionPermissions } from '../../../src/lib/commander/promotionRoles';
import { readBigWinsEnabled } from '../../../src/lib/commander/bigWinTakeover';
import { emptyDrawing } from '../../../src/lib/commander/drawing';
import { buildPromotionsNow } from '../../../src/lib/commander/promotionsNow';
import { readPeriodState, memberNamesFor, withMemberName } from '../high-hands/index';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/now');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return undefined;
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    const staff = await guardStaff(req, res);
    if (!staff) return undefined;
    if (!canDo(staff, 'promotions.now')) {
      return res.status(403).json({ success: false, code: 'FORBIDDEN', error: 'Promotions Now Is Not Available For Your Role' });
    }
    const venueId = req.query.venue_id || (staff && staff !== true ? staff.venue_id : null);
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Promotions')) return undefined;

    const sb = getSupabase();
    const now = new Date();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const dayStart = businessDayStartISO(now, timeZone, rolloverHour);
    const today = businessDateKey(now, timeZone, rolloverHour);

    const [promosRead, jackpotsRead, handsRead, awardsRead] = await Promise.all([
      sb.from('commander_promotions')
        .select('id, name, promotion_type, status, is_active, prize_type, prize_value, start_date, end_date, start_time, end_time, days_of_week, days_active, settings')
        .eq('venue_id', venueId)
        .in('status', ['active', 'scheduled'])
        .limit(500),
      sb.from('commander_progressive_jackpots')
        .select('id, name, current_amount, seed_amount, status')
        .eq('venue_id', venueId)
        .limit(50),
      sb.from('commander_high_hands')
        .select('id, venue_id, promotion_id, player_id, player_name, hand_rank, notes, prize_amount, status, verified, verified_at, created_at, table_number')
        .eq('venue_id', venueId)
        .gte('created_at', dayStart)
        .order('created_at', { ascending: false })
        .limit(300),
      sb.from('commander_promotion_awards')
        .select('id, promotion_id, player_id, player_name, award_type, prize_value, prize_description, status, created_at, approved_at')
        .eq('venue_id', venueId)
        .in('status', ['pending', 'approved'])
        .order('created_at', { ascending: false })
        .limit(100),
    ]);
    for (const r of [promosRead, jackpotsRead, handsRead, awardsRead]) {
      if (r.error && !['42P01', 'PGRST205'].includes(String(r.error.code))) throw r.error;
    }

    const promotions = annotateRunningNow(promosRead.data || [], now, timeZone);
    const hhPromo = promotions.find((p) => p.promotion_type === 'high_hand' && p.status === 'active') || null;
    const intervalStart = await resolveHighHandIntervalStart(sb, { venueId, promotionId: hhPromo?.id || null, timeZone, rolloverHour });
    const hands = handsRead.data || [];
    const periodHands = hands.filter((h) => h.verified_at && new Date(h.created_at) >= new Date(intervalStart));
    const period = hhPromo
      ? await readPeriodState(sb, { venueId, promotionId: hhPromo.id, timeZone, intervalStart, hands: periodHands, now })
      : null;

    const names = await memberNamesFor(sb, [...hands, ...(awardsRead.data || []), period?.winner].filter(Boolean));
    const named = (row) => (row ? withMemberName(row, names) : row);

    const data = buildPromotionsNow({
      now,
      today,
      promotions,
      jackpots: jackpotsRead.data || [],
      hands: hands.map(named),
      awards: (awardsRead.data || []).map(named),
      period: period ? { ...period, winner: named(period.winner) } : null,
      drawingOf: (p) => emptyDrawing(p.settings),
      isPaid: isPaidHighHand,
    });
    const tvBigWins = await readBigWinsEnabled(sb, venueId);

    return res.status(200).json({
      success: true,
      data: { ...data, tv_big_wins: tvBigWins, permissions: promotionPermissions(staff), time_zone: timeZone, generated_at: now.toISOString() },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { console.warn('[promotions/now] report failed'); }
    console.warn('[promotions/now] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Could Not Load Promotions Now' });
    return undefined;
  }
}
