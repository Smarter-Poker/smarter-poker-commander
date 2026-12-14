/**
 * The signed-in player's own check-in code and reminders for one event
 * (2026-12-14, Phase 6). Reached from smarter.poker through the hub's player
 * tournament proxy with the player's Bearer token.
 *
 * GET  /api/commander/tournaments/[id]/my-checkin
 *   -> { entry_id, status, paid, code, alerts: { on, channels: { push, sms, email } } }
 *   404 NOT_REGISTERED when the player has no live entry in the event.
 * PUT  { alerts: true | false }  turns this event's reminders on or off.
 *
 * The code is the QR the cashier scans (src/lib/commander/checkinCode.js).
 * Channels come from the player's existing notification preferences for the
 * room (commander_player_preferences); reminders go only to the player's own
 * account, never to a number typed in here.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { getUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { mintCheckinCode, isEntryPaid } from '../../../../src/lib/commander/checkinCode';
import { alertChannelsFromPreferences } from '../../../../src/lib/commander/tournamentAlerts';

const LIVE = ['registered', 'alternate', 'seated', 'active', 'bagged'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co', requireServiceRoleKey('tournaments/[id]/my-checkin'));
  }
  return _supabase;
}

async function readOwnEntry(tournamentId, playerId) {
  const { data, error } = await getSupabase()
    .from('commander_tournament_entries')
    .select('id, tournament_id, player_id, status, payment_method, cashier_staff_id, metadata, registered_at')
    .eq('tournament_id', tournamentId)
    .eq('player_id', playerId)
    .in('status', LIVE)
    .order('registered_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

async function shape(entry, venueId, playerId) {
  let prefs = null;
  if (venueId != null) {
    const { data, error } = await getSupabase()
      .from('commander_player_preferences')
      .select('notification_preferences')
      .eq('venue_id', venueId)
      .eq('player_id', playerId)
      .maybeSingle();
    // The channels shown are informational; on a failed read show the defaults.
    if (error) console.warn('[my-checkin] preferences read failed:', error.message);
    prefs = error ? null : (data?.notification_preferences || null);
  }
  return {
    entry_id: entry.id,
    status: entry.status,
    paid: isEntryPaid(entry),
    code: mintCheckinCode(entry.id),
    alerts: { on: entry.metadata?.alerts_off !== true, channels: alertChannelsFromPreferences(prefs) },
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'PUT'].includes(req.method)) {
    res.setHeader('Allow', ['GET', 'PUT']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  }
  if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;
  try {
    const tournamentId = String(req.query.id || '');
    if (!UUID_RE.test(tournamentId)) {
      return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' } });
    }
    const user = await getUser(req, res);
    if (!user?.id) return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Sign In To See Your Check-In Code' } });

    const { data: tournament, error: tErr } = await getSupabase()
      .from('commander_tournaments').select('id, venue_id').eq('id', tournamentId).maybeSingle();
    if (tErr) throw tErr;
    if (!tournament) return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });

    let entry = await readOwnEntry(tournamentId, user.id);
    if (!entry) return res.status(404).json({ success: false, error: { code: 'NOT_REGISTERED', message: 'You Are Not Registered For This Tournament' } });

    if (req.method === 'PUT') {
      if (typeof req.body?.alerts !== 'boolean') {
        return res.status(400).json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Alerts Must Be On Or Off' } });
      }
      const metadata = { ...(entry.metadata || {}) };
      if (req.body.alerts) delete metadata.alerts_off; else metadata.alerts_off = true;
      let update = getSupabase()
        .from('commander_tournament_entries')
        .update({ metadata })
        .eq('id', entry.id)
        .eq('player_id', user.id)
        .eq('tournament_id', tournamentId)
        .in('status', LIVE);
      // A cage conversion, seat correction or another preference request may
      // have changed metadata since this read. Never write its old snapshot
      // over newer financial/audit markers or a cancelled registration.
      update = entry.metadata == null ? update.is('metadata', null) : update.eq('metadata', JSON.stringify(entry.metadata));
      const { data: updated, error: uErr } = await update
        .select('id, tournament_id, player_id, status, payment_method, cashier_staff_id, metadata, registered_at')
        .maybeSingle();
      if (uErr) throw uErr;
      if (!updated) return res.status(409).json({ success: false, error: { code: 'ENTRY_CHANGED', message: 'Your Registration Changed. Please Refresh And Try Again' } });
      entry = updated;
    }

    if (!mintCheckinCode(entry.id)) {
      return res.status(503).json({ success: false, error: { code: 'NOT_CONFIGURED', message: 'Check-In Codes Are Not Available Right Now' } });
    }
    const body = { success: true, data: await shape(entry, tournament.venue_id, user.id) };
    return res.status(200).json(body);
  } catch (err) {
    try { reportApiError(err, req); } catch { /* logging only */ }
    console.warn('[my-checkin] error:', err?.message || err);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Could Not Load Your Check-In Code' } });
  }
}
