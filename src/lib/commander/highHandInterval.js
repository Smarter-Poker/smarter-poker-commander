/**
 * High hand award interval.
 *
 * A high hand promotion pays one winner per interval. The interval starts at
 * the later of the venue business day start and the promotion's
 * settings.period_started_at / last_period_closed_at (stamped by Close Period).
 *
 * QA 2026-12-07 (O-9): paying a hand from its row and then pressing Close
 * Period paid the NEXT unpaid hand too, because the "current high" skipped
 * paid hands. An interval whose winner is already paid is closed without a
 * second payout; isPaidHighHand() is the one test for "paid".
 */
import { businessDayStartISO } from './businessDate';

export function isPaidHighHand(row) {
  if (!row) return false;
  if (row.paid_at || row.status === 'paid') return true;
  return typeof row.notes === 'string' && row.notes.includes('[PAID');
}

export function intervalStartFrom(promoSettings, todayStartIso) {
  const cutoff = promoSettings?.period_started_at || promoSettings?.last_period_closed_at || null;
  const cutoffMs = cutoff ? new Date(cutoff).getTime() : NaN;
  if (Number.isFinite(cutoffMs) && cutoffMs > new Date(todayStartIso).getTime()) {
    return new Date(cutoffMs).toISOString();
  }
  return todayStartIso;
}

export async function resolveHighHandIntervalStart(supabase, { venueId, promotionId = null, timeZone, rolloverHour = 0 }) {
  const todayStart = businessDayStartISO(new Date(), timeZone, rolloverHour);
  let q = supabase.from('commander_promotions').select('id, settings').eq('venue_id', venueId).limit(1);
  q = promotionId ? q.eq('id', promotionId) : q.eq('promotion_type', 'high_hand').eq('status', 'active');
  const { data, error } = await q;
  if (error) {
    console.warn('[highHandInterval] promotion lookup failed:', error.message || error);
    return todayStart;
  }
  return intervalStartFrom(data?.[0]?.settings, todayStart);
}

/** The paid hand that already won this interval, if any. */
export function periodWinner(hands) {
  return (Array.isArray(hands) ? hands : []).find((h) => isPaidHighHand(h)) || null;
}
