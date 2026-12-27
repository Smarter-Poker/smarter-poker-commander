/**
 * Commercial VIP & Streamed Feature-Table Curated Lineup Builder API
 * Phase 3 Wave 2 - Item #15
 *
 * GET  /api/commander/streaming/feature-lineups
 *      Lists curated VIP / streamed feature-table lineups (`commander_feature_lineups`)
 *      with seat-lock status (`bypass_public_fifo_waitlist: true`).
 * POST /api/commander/streaming/feature-lineups
 *      `create_lineup` | `add_player` | `rsvp_update` | `set_status`
 *      Supports HMAC-signed player RSVP tokens (`rsvp_token`) for direct player RSVP,
 *      enforces minimum buy-in & hours commitment, and automatically promotes ordered
 *      standby alternates when a main seat declines or marks no-show.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, verifyStaffSession } from '../../../src/lib/commander/auth';
import { SUPERVISOR_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DEFAULT_FEATURE_MAIN_SEATS,
  VALID_LINEUP_STATUSES,
  applyFeatureLineupRsvpUpdate,
  buildFeatureTableSeatLockState,
  clampFeatureMainSeats,
  mintFeatureLineupRsvpToken,
  normalizeFeatureLineupRoster,
  validateLineupPlayerCommitment,
  verifyFeatureLineupRsvpToken,
} from '../../../src/lib/commander/featureLineupBuilder';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('streaming/feature-lineups');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const sb = getSupabase();

    if (req.method === 'GET') {
      const rsvpToken = typeof req.query?.rsvp_token === 'string' ? req.query.rsvp_token.trim() : '';
      const queryLineupId = typeof req.query?.lineup_id === 'string' ? req.query.lineup_id.trim() : '';
      const querySeatEntryId = typeof req.query?.seat_entry_id === 'string' ? req.query.seat_entry_id.trim() : '';

      // Token-authenticated PII-safe player VIP RSVP invitation preview (BEFORE guardStaff)
      if (rsvpToken && queryLineupId && querySeatEntryId) {
        const { data: lineup, error: findErr } = await sb
          .from('commander_feature_lineups')
          .select('id, venue_id, title, table_number, game_type, stakes, min_buyin_cents, min_hours_commitment, scheduled_start, stream_delay_minutes, status, roster')
          .eq('id', queryLineupId)
          .maybeSingle();

        if (findErr) throw findErr;
        if (!lineup) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Feature Lineup Not Found' },
          });
        }

        const verifyLineupRsvpToken = verifyFeatureLineupRsvpToken;
        const tokenCheck = verifyLineupRsvpToken({
          token: rsvpToken,
          lineupId: lineup.id,
          seatEntryId: querySeatEntryId,
          venueId: lineup.venue_id,
        });
        if (!tokenCheck.valid) {
          return res.status(401).json({
            success: false,
            error: { code: tokenCheck.reason, message: 'Invalid Or Expired Feature-Lineup RSVP Token' },
          });
        }

        const normalizedRoster = normalizeFeatureLineupRoster(lineup.roster || []);
        const inviteeEntry = normalizedRoster.find((r) => String(r.seat_entry_id) === querySeatEntryId);
        if (!inviteeEntry) {
          return res.status(404).json({
            success: false,
            error: { code: 'SEAT_ENTRY_NOT_FOUND', message: 'Player Entry Not Found On Feature Lineup' },
          });
        }

        const { data: venueRow, error: venueErr } = await sb
          .from('poker_venues')
          .select('id, name')
          .eq('id', lineup.venue_id)
          .maybeSingle();
        if (venueErr) {
          console.warn('[api/streaming/feature-lineups] venue lookup warning:', venueErr.message || venueErr);
        }

        return res.status(200).json({
          success: true,
          data: {
            lineup_id: lineup.id,
            title: lineup.title,
            venue_id: lineup.venue_id,
            venue_name: venueRow?.name || 'Club Commander',
            game_type: lineup.game_type,
            stakes: lineup.stakes,
            min_buyin_cents: lineup.min_buyin_cents,
            min_hours_commitment: lineup.min_hours_commitment,
            scheduled_start: lineup.scheduled_start,
            stream_delay_minutes: lineup.stream_delay_minutes,
            status: lineup.status,
            invitee: {
              seat_entry_id: inviteeEntry.seat_entry_id,
              player_name: inviteeEntry.player_name,
              role: inviteeEntry.role,
              rsvp_status: inviteeEntry.rsvp_status,
              reserved_seat_number: inviteeEntry.role === 'main' ? (inviteeEntry.seat_number ?? null) : null,
            },
          },
        });
      }

      const staff = await guardStaff(req, res);
      if (!staff) return;
      if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Feature-Table Curated Lineups')) return;

      const venueId = Number(req.query?.venue_id ?? staff.venue_id);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Feature-Table Curated Lineups')) return;

      const { data: rows, error: readErr } = await sb
        .from('commander_feature_lineups')
        .select('id, venue_id, title, table_number, game_type, stakes, min_buyin_cents, min_hours_commitment, scheduled_start, stream_delay_minutes, status, roster, notes, created_by, updated_at, created_at')
        .eq('venue_id', venueId)
        .order('scheduled_start', { ascending: false })
        .limit(500);

      if (readErr) throw readErr;

      const lineups = (Array.isArray(rows) ? rows : []).map((row) => {
        const rsvpTokens = {};
        for (const entry of Array.isArray(row.roster) ? row.roster : []) {
          if (entry?.seat_entry_id) {
            try {
              rsvpTokens[entry.seat_entry_id] = mintFeatureLineupRsvpToken({
                lineupId: row.id,
                seatEntryId: entry.seat_entry_id,
                venueId: row.venue_id,
              });
            } catch {
              /* secret optional in isolated test environments */
            }
          }
        }
        return {
          ...row,
          rsvp_tokens: rsvpTokens,
          seat_lock: buildFeatureTableSeatLockState(row),
        };
      });

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          lineups,
        },
      });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = String(body.action || 'create_lineup').trim().toLowerCase();
    const nowIso = new Date().toISOString();

    // Token-authenticated player RSVP update OR staff supervisor RSVP update
    if (action === 'rsvp_update') {
      const lineupId = String(body.lineup_id || '').trim();
      const seatEntryId = String(body.seat_entry_id || '').trim();
      const nextStatus = String(body.rsvp_status || '').trim().toLowerCase();

      if (!lineupId || !seatEntryId || !nextStatus) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'lineup_id, seat_entry_id, And rsvp_status Are Required' },
        });
      }

      const { data: lineup, error: findErr } = await sb
        .from('commander_feature_lineups')
        .select('id, venue_id, title, table_number, game_type, stakes, min_buyin_cents, min_hours_commitment, status, roster')
        .eq('id', lineupId)
        .maybeSingle();
      if (findErr) throw findErr;
      if (!lineup) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Feature Lineup Not Found' },
        });
      }

      if (body.rsvp_token) {
        const tokenCheck = verifyFeatureLineupRsvpToken({
          token: String(body.rsvp_token),
          lineupId: lineup.id,
          seatEntryId,
          venueId: lineup.venue_id,
        });
        if (!tokenCheck.valid) {
          return res.status(401).json({
            success: false,
            error: { code: tokenCheck.reason, message: 'Invalid Or Expired Feature-Lineup RSVP Token' },
          });
        }
      } else {
        const staffAuth = await verifyStaffSession(req);
        if (staffAuth?.error || !staffAuth?.staff) {
          return res.status(401).json({
            success: false,
            error: { code: 'AUTH_REQUIRED', message: 'Valid Staff Session Or Signed RSVP Token Required' },
          });
        }
        if (denyUnlessRole(res, staffAuth.staff, SUPERVISOR_ROLES, 'Updating Feature-Lineup RSVP')) return;
        if (denyCrossVenue(res, staffAuth.staff, lineup, 'Feature-Lineup RSVP')) return;
      }

      const rsvpOutcome = applyFeatureLineupRsvpUpdate({
        roster: lineup.roster,
        seatEntryId,
        nextStatus,
        maxMainSeats: clampFeatureMainSeats(body.max_main_seats ?? DEFAULT_FEATURE_MAIN_SEATS),
      });

      if (!rsvpOutcome.updated) {
        return res.status(404).json({
          success: false,
          error: { code: 'SEAT_ENTRY_NOT_FOUND', message: 'Player Entry Not Found On Feature Lineup' },
        });
      }

      const { data: updated, error: updateErr } = await sb
        .from('commander_feature_lineups')
        .update({
          roster: rsvpOutcome.roster,
          updated_at: nowIso,
        })
        .eq('id', lineup.id)
        .eq('venue_id', lineup.venue_id)
        .select('id, venue_id, title, table_number, game_type, stakes, min_buyin_cents, min_hours_commitment, scheduled_start, stream_delay_minutes, status, roster, updated_at')
        .maybeSingle();

      if (updateErr) throw updateErr;

      return res.status(200).json({
        success: true,
        data: {
          lineup: updated,
          promoted_alternate: rsvpOutcome.promoted_alternate,
          seat_lock: buildFeatureTableSeatLockState(updated),
        },
      });
    }

    // All remaining write actions require supervisor staff session
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, SUPERVISOR_ROLES, 'Managing Feature-Table Curated Lineups')) return;

    const venueId = Number(body.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Feature-Table Curated Lineups')) return;

    if (action === 'create_lineup') {
      const title = String(body.title || '').trim();
      const gameType = String(body.game_type || '').trim();
      const stakes = String(body.stakes || '').trim();
      const scheduledStart = body.scheduled_start ? String(body.scheduled_start).trim() : nowIso;

      if (!title || !gameType || !stakes || Number.isNaN(Date.parse(scheduledStart))) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'title, game_type, stakes, And Valid scheduled_start Are Required' },
        });
      }

      const maxMainSeats = clampFeatureMainSeats(body.max_main_seats ?? DEFAULT_FEATURE_MAIN_SEATS);
      const minBuyinCents = Math.max(0, Math.round(Number(body.min_buyin_cents) || 0));
      const minHoursCommitment = Math.max(0, Number(body.min_hours_commitment ?? 4) || 0);
      const delayMinutes = Math.max(5, Math.min(120, Math.round(Number(body.stream_delay_minutes ?? 15) || 15)));
      const normalizedRoster = normalizeFeatureLineupRoster(body.roster || [], { maxMainSeats });

      const { data: created, error: createErr } = await sb
        .from('commander_feature_lineups')
        .insert({
          venue_id: venueId,
          title: title.slice(0, 140),
          table_number: Number.isInteger(Number(body.table_number)) ? Number(body.table_number) : null,
          game_type: gameType.slice(0, 40),
          stakes: stakes.slice(0, 40),
          min_buyin_cents: minBuyinCents,
          min_hours_commitment: minHoursCommitment,
          scheduled_start: new Date(Date.parse(scheduledStart)).toISOString(),
          stream_delay_minutes: delayMinutes,
          status: 'curating',
          roster: normalizedRoster,
          notes: body.notes ? String(body.notes).trim().slice(0, 500) : null,
          created_by: staff.id || null,
        })
        .select('id, venue_id, title, table_number, game_type, stakes, min_buyin_cents, min_hours_commitment, scheduled_start, stream_delay_minutes, status, roster, notes, created_at')
        .maybeSingle();

      if (createErr) throw createErr;

      return res.status(201).json({
        success: true,
        data: {
          lineup: created,
          seat_lock: buildFeatureTableSeatLockState(created, { maxMainSeats }),
        },
      });
    }

    if (action === 'add_player') {
      const lineupId = String(body.lineup_id || '').trim();
      const playerName = String(body.player_name || '').trim();
      if (!lineupId || !playerName) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'lineup_id And player_name Are Required' },
        });
      }

      const { data: lineup, error: findErr } = await sb
        .from('commander_feature_lineups')
        .select('id, venue_id, min_buyin_cents, min_hours_commitment, status, roster')
        .eq('id', lineupId)
        .maybeSingle();
      if (findErr) throw findErr;
      if (!lineup) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Feature Lineup Not Found' },
        });
      }
      if (denyCrossVenue(res, staff, lineup, 'Feature Lineup')) return;

      const commitment = validateLineupPlayerCommitment({
        committedBuyinCents: body.committed_buyin_cents ?? lineup.min_buyin_cents,
        committedHours: body.committed_hours ?? lineup.min_hours_commitment,
        minBuyinCents: lineup.min_buyin_cents,
        minHoursCommitment: lineup.min_hours_commitment,
      });
      if (!commitment.valid) {
        return res.status(422).json({
          success: false,
          error: { code: commitment.code, message: commitment.reason },
        });
      }

      const seatEntryId = crypto.randomUUID();
      const maxMainSeats = clampFeatureMainSeats(body.max_main_seats ?? DEFAULT_FEATURE_MAIN_SEATS);
      const nextRoster = normalizeFeatureLineupRoster(
        [
          ...(Array.isArray(lineup.roster) ? lineup.roster : []),
          {
            seat_entry_id: seatEntryId,
            member_id: body.member_id || null,
            player_id: body.player_id || null,
            player_name: playerName,
            vpip_tag: body.vpip_tag || null,
            role: body.role === 'alternate' ? 'alternate' : 'main',
            rsvp_status: body.rsvp_status || 'invited',
            committed_buyin_cents: commitment.committed_buyin_cents,
            committed_hours: commitment.committed_hours,
          },
        ],
        { maxMainSeats },
      );

      const { data: updated, error: updateErr } = await sb
        .from('commander_feature_lineups')
        .update({ roster: nextRoster, updated_at: nowIso })
        .eq('id', lineup.id)
        .eq('venue_id', venueId)
        .select('id, venue_id, title, table_number, game_type, stakes, min_buyin_cents, min_hours_commitment, scheduled_start, stream_delay_minutes, status, roster, updated_at')
        .maybeSingle();

      if (updateErr) throw updateErr;

      let rsvpToken = null;
      try {
        rsvpToken = mintFeatureLineupRsvpToken({
          lineupId: lineup.id,
          seatEntryId,
          venueId,
        });
      } catch { /* secret optional in isolated test environments */ }

      return res.status(200).json({
        success: true,
        data: {
          lineup: updated,
          seat_entry_id: seatEntryId,
          rsvp_token: rsvpToken,
          seat_lock: buildFeatureTableSeatLockState(updated, { maxMainSeats }),
        },
      });
    }

    if (action === 'set_status') {
      const lineupId = String(body.lineup_id || '').trim();
      const nextStatus = String(body.status || '').trim().toLowerCase();
      if (!lineupId || !VALID_LINEUP_STATUSES.includes(nextStatus)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: `status Must Be One Of: ${VALID_LINEUP_STATUSES.join(', ')}` },
        });
      }

      const { data: updated, error: updateErr } = await sb
        .from('commander_feature_lineups')
        .update({ status: nextStatus, updated_at: nowIso })
        .eq('id', lineupId)
        .eq('venue_id', venueId)
        .select('id, venue_id, title, table_number, status, roster, updated_at')
        .maybeSingle();

      if (updateErr) throw updateErr;
      if (!updated) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Feature Lineup Not Found' },
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          lineup: updated,
          seat_lock: buildFeatureTableSeatLockState(updated),
        },
      });
    }

    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_ACTION', message: 'Action Must Be create_lineup, add_player, rsvp_update, Or set_status' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[api/streaming/feature-lineups] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
