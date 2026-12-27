/**
 * Tournament Series Overlay Risk Simulator API (Phase 3 - Item #27)
 * POST /api/commander/tournaments/overlay-simulator
 *
 * Computes per-event breakeven entries, expected entries, P10/P50/P90 overlay
 * exposure in cents, and series-wide net fee margin using historical room
 * turnout by buy-in tier when available.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { simulateSeriesOverlayRisk } from '../../../src/lib/commander/seriesOverlayAndGpi';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/overlay-simulator');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Tournament Series Overlay Simulator')) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({ success: false, error: 'Valid Positive Venue ID Is Required' });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    if (!Array.isArray(body.events) || body.events.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'events Array With At Least One Scheduled Event Is Required',
      });
    }
    if (body.events.length > 100) {
      return res.status(400).json({
        success: false,
        error: 'Maximum Of 100 Events Per Series Overlay Simulation',
      });
    }

    let historicalTurnoutByBuyinTier = body.historical_turnout_by_buyin_tier && typeof body.historical_turnout_by_buyin_tier === 'object'
      ? { ...body.historical_turnout_by_buyin_tier }
      : {};

    // Enrich tier priors from venue's completed tournament history when caller did not provide explicit tier map
    if (Object.keys(historicalTurnoutByBuyinTier).length === 0) {
      const sb = getSupabase();
      const { data: pastRows, error: pastErr } = await sb
        .from('commander_tournaments')
        .select('id, buyin_amount, current_entries, status')
        .eq('venue_id', venueId)
        .eq('status', 'completed')
        .limit(500);

      if (pastErr) {
        console.warn('[overlay-simulator] historical tournaments warning:', pastErr.message || pastErr);
      } else if (Array.isArray(pastRows) && pastRows.length > 0) {
        const buckets = { low: [], mid: [], high: [], main: [] };
        for (const r of pastRows) {
          const entries = Number(r?.current_entries) || 0;
          if (entries <= 0) continue;
          const buyinCents = Math.round((Number(r?.buyin_amount) || 0) * 100);
          const tier = buyinCents < 20000 ? 'low' : buyinCents < 60000 ? 'mid' : buyinCents < 150000 ? 'high' : 'main';
          buckets[tier].push(entries);
        }
        const computed = {};
        for (const [tier, counts] of Object.entries(buckets)) {
          if (counts.length > 0) {
            const meanTotal = counts.reduce((a, b) => a + b, 0) / counts.length;
            computed[tier] = Math.max(10, Math.round(meanTotal / 1.22));
          }
        }
        historicalTurnoutByBuyinTier = computed;
      }
    }

    const simulation = simulateSeriesOverlayRisk({
      events: body.events,
      historicalTurnoutByBuyinTier,
      reentryRate: body.reentry_rate ?? 0.22,
    });

    return res.status(200).json({
      success: true,
      data: {
        venue_id: venueId,
        historical_turnout_by_buyin_tier: historicalTurnoutByBuyinTier,
        ...simulation,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch { /* ignore */ }
    console.warn('[api/tournaments/overlay-simulator] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
