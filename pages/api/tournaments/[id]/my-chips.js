/**
 * Player Self-Update Chip Count API
 * POST /api/commander/tournaments/[id]/my-chips
 * 
 * Allows authenticated players to update their own chip count during a tournament.
 * Inspired by WSOP+ player self-report feature.
 * 
 * Security: Only the player themselves can update their own chips.
 * Validation: Tournament must be running, player must be active in the tournament.
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { guardUser } from '../../../../src/lib/commander/auth';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { chipCountRefusal } from '../../../../src/lib/commander/chipCountRefusal';

// Matches entries/[entryId]/chips.js: the staff-side writer of the same column.
const MAX_CHIPS = 2000000000;

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('tournaments/[id]/my-chips');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: USER - requires authenticated user
export default async function handler(req, res) {
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }


    res.setHeader('Cache-Control', 'private, no-store');

    if (!['GET', 'POST'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
    }

    const { id: tournamentId } = req.query;

    // Authenticate player (supports both Bearer JWT and cookie-based sessions)
    const user = await guardUser(req, res);
    if (!user) return;

      // GET returns the player's own live status, including their place in the
      // alternates queue. The hub page cannot compute that itself because RLS
      // hides other players' entries.
      if (req.method === 'GET') {
          const { data: myEntry, error: myEntryErr } = await getSupabase()
              .from('commander_tournament_entries')
              .select('id, status, table_number, seat_number, current_chips, rebuy_count, addon_taken, finish_position, payout_amount, registered_at, created_at, metadata')
              .eq('tournament_id', tournamentId)
              .eq('player_id', user.id)
              .neq('status', 'cancelled')
              .order('registered_at', { ascending: false, nullsFirst: false })
              .limit(1)
              .maybeSingle();

          if (myEntryErr) {
              console.error('[my-chips] Entry lookup error:', myEntryErr.message || myEntryErr);
              return res.status(500).json({ success: false, error: { code: 'DATABASE_ERROR', message: 'Database Error' } });
          }

          if (!myEntry) {
              return res.status(200).json({ success: true, data: { entry: null, queue_position: null } });
          }

          const { metadata: entryMeta, ...publicEntry } = myEntry;
          const hydratedEntry = {
              ...publicEntry,
              self_reported_chips: entryMeta?.self_reported_chips ?? null,
              self_reported_at: entryMeta?.self_reported_at ?? null,
          };

          let queuePosition = null;
          let alternatesAhead = null;
          if (myEntry.status === 'alternate') {
              const { data: queue, error: queueErr } = await getSupabase()
                  .from('commander_tournament_entries')
                  .select('id, registered_at, created_at')
                  .eq('tournament_id', tournamentId)
                  .eq('status', 'alternate')
                  .order('registered_at', { ascending: true, nullsFirst: false })
                  .order('created_at', { ascending: true })
                  .limit(500);
              if (queueErr) {
                  console.error('[my-chips] Alternates queue lookup error:', queueErr.message || queueErr);
              } else {
                  const idx = (queue || []).findIndex(q => q.id === myEntry.id);
                  if (idx >= 0) {
                      queuePosition = idx + 1;
                      alternatesAhead = idx;
                  }
              }
          }

          return res.status(200).json({
              success: true,
              data: { entry: hydratedEntry, queue_position: queuePosition, alternates_ahead: alternatesAhead }
          });
      }

      try {
          const { chips } = req.body || {};

          // Upper bound matches chips.js MAX_CHIPS. Without it, Number('1e20')
          // passes isNaN and < 0, survives Math.floor, and the integer column
          // raises 22003 - a 500 for what is a validation error. Also reject
          // blank strings, booleans, and objects that Number() coerces to 0/1.
          const isInvalidChipType =
            chips === undefined ||
            chips === null ||
            typeof chips === 'boolean' ||
            typeof chips === 'object' ||
            (typeof chips === 'string' && chips.trim() === '');
          const parsedChips = isInvalidChipType ? NaN : Number(chips);
          if (!Number.isFinite(parsedChips) || parsedChips < 0 || parsedChips > MAX_CHIPS) {
              return res.status(400).json({
                  success: false,
                  error: { code: 'VALIDATION_ERROR', message: `Valid Chip Count Required (A Whole Number From 0 To ${MAX_CHIPS.toLocaleString()})` }
              });
          }

          // Verify tournament exists and allows player chip self-reporting
          const { data: tournament, error: tErr } = await getSupabase()
              .from('commander_tournaments')
              .select('id, status, name, settings')
              .eq('id', tournamentId)
              .maybeSingle();

          if (tErr || !tournament) {
              return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Tournament Not Found' } });
          }

          const tSettings = (tournament.settings && typeof tournament.settings === 'object' && !Array.isArray(tournament.settings))
              ? tournament.settings
              : {};
          if (tSettings.allow_player_self_report_chips === false) {
              return res.status(403).json({
                  success: false,
                  error: { code: 'SELF_REPORT_DISABLED', message: 'Player Chip Self-Reporting Is Disabled For This Tournament' }
              });
          }

          if (tournament.status === 'final_table') {
              return res.status(403).json({
                  success: false,
                  error: { code: 'FINAL_TABLE_LOCKED', message: 'Player Chip Self-Reporting Is Disabled At The Final Table' }
              });
          }

          if (!['running', 'paused'].includes(tournament.status)) {
              return res.status(400).json({ success: false, error: { code: 'NOT_RUNNING', message: 'Tournament Is Not Currently Running' } });
          }

          // Find the player's active entry
          const { data: entry, error: eErr } = await getSupabase()
              .from('commander_tournament_entries')
              .select('id, player_id, current_chips, status, metadata')
              .eq('tournament_id', tournamentId)
              .eq('player_id', user.id)
              // Player self-reported chip count. 'bagged' excluded on purpose:
              // between days the bagged count recorded by the floor is the
              // authoritative number and a player must not be able to type
              // over it. (The route also gates on a running tournament, and
              // bag-and-tag leaves the event 'paused'.)
              .in('status', ['active', 'seated', 'registered'])
              // A re-entry player has MORE THAN ONE row here, and maybeSingle()
              // errors on multiple rows rather than picking one - so eErr was
              // truthy and every re-entered player got 404 NOT_REGISTERED. The
              // GET branch above was fixed with exactly this order+limit;
              // the POST branch was left behind. Newest entry is the live one.
              .order('registered_at', { ascending: false, nullsFirst: false })
              .limit(1)
              .maybeSingle();

          if (eErr || !entry) {
              return res.status(404).json({ success: false, error: { code: 'NOT_REGISTERED', message: 'You Are Not Registered In This Tournament' } });
          }

          // Isolate player self-reports from authoritative current_chips (which feeds
          // ICM/Chip-Chop deals, Day-2 bag-and-tag, and milestone satellites).
          const authoritativeChips = Number(entry.current_chips) || 0;
          const selfReportedChips = Math.floor(parsedChips);
          const selfReportedAt = new Date().toISOString();

          const { error: updateErr } = await getSupabase()
              .from('commander_tournament_entries')
              .update({
                  metadata: {
                      ...(entry.metadata || {}),
                      self_reported_chips: selfReportedChips,
                      self_reported_at: selfReportedAt,
                      last_self_reported: selfReportedAt,
                      reported_by: 'player'
                  }
              })
              .eq('id', entry.id)
              .eq('tournament_id', tournamentId);

          const refusal = updateErr && chipCountRefusal(updateErr);
          if (refusal) return res.status(409).json(refusal);
          if (updateErr) {
              console.warn('Update chips error:', updateErr);
              return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Failed To Update Chips' } });
          }

          return res.status(200).json({
              success: true,
              data: {
                  previous_chips: authoritativeChips,
                  authoritative_chips: authoritativeChips,
                  current_chips: authoritativeChips,
                  self_reported_chips: selfReportedChips,
                  self_reported_at: selfReportedAt,
                  tournament_name: tournament.name
              }
          });
      } catch (err) {
          console.warn('My chips error:', err);
          return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
