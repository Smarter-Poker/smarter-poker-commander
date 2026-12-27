/**
 * Tournament Rebuy / Add-On Runner Dispatch API
 * POST /api/commander/tournaments/[id]/entries/[entryId]/runner-request
 *
 * Allows a signed-in staff member OR a table-locked paired table tablet to
 * dispatch a high-priority rebuy or add-on chip runner ticket to the cage/floor
 * queue (`commander_service_requests`) without touching cash directly at the table.
 */
// Auth: STAFF_OR_PAIRED_TABLET
import { rebuyPrice } from '../../../../../../src/lib/commander/rebuyPrice';
import { createClient } from '../../../../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../../../src/lib/commander/serviceRoleKey';
import { denyTableStaff } from '../../../../../../src/lib/commander/tournamentRoles';
import { UUID_RE } from '../../../../../../src/lib/commander/memberQrLookup';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
} from '../../../../../../src/lib/commander/tableTabletAuth';
import { resolveAuditActor } from '../../../../../../src/lib/commander/auditActor';
import { parseBlindStructure, displayPlayLevelNumber } from '../../../../../../src/lib/parseBlindStructure';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/entries/[entryId]/runner-request');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const VALID_RUNNER_TYPES = new Set(['rebuy_runner', 'addon_runner']);
const OPEN_REQUEST_STATUSES = ['pending', 'acknowledged', 'in_progress'];
const REBUY_ELIGIBLE_STATUSES = new Set(['registered', 'seated', 'active']);
const ADDON_ELIGIBLE_STATUSES = new Set(['registered', 'seated', 'active']);
const HIGH_PRIORITY_LEVEL = 2;

function sanitizeNotes(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}

function readIdempotencyKey(req, body, fallbackKey) {
  const fromBody = typeof body?.idempotency_key === 'string' ? body.idempotency_key.trim() : '';
  const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {};
  let rawHeader = headers['x-idempotency-key'];
  if (rawHeader === undefined) {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === 'x-idempotency-key') {
        rawHeader = v;
        break;
      }
    }
  }
  const fromHeader = Array.isArray(rawHeader)
    ? String(rawHeader[0] || '').trim()
    : typeof rawHeader === 'string'
      ? rawHeader.trim()
      : '';
  const resolved = fromHeader || fromBody || fallbackKey;
  return resolved ? String(resolved).slice(0, 160) : fallbackKey;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const { id: tournamentId, entryId } = req.query || {};
    if (
      !tournamentId ||
      !entryId ||
      !UUID_RE.test(String(tournamentId)) ||
      !UUID_RE.test(String(entryId))
    ) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Valid UUID Tournament ID And Entry ID Are Required',
        },
      });
    }

    const supabase = getSupabase();
    const caller = await resolveTableTabletCaller(req, res, supabase, { allowDevice: true });
    if (!caller.ok) return;
    if (caller.access === 'staff' && denyTableStaff(res, caller.staff)) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const runnerType = typeof body.request_type === 'string' ? body.request_type.trim() : '';
    if (!VALID_RUNNER_TYPES.has(runnerType)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'request_type Must Be rebuy_runner Or addon_runner',
        },
      });
    }

    const [{ data: tournament, error: tErr }, { data: entry, error: eErr }] = await Promise.all([
      supabase
        .from('commander_tournaments')
        .select(
          'id, venue_id, name, status, allows_rebuys, buyin_fee, rebuy_amount, rebuy_chips, max_rebuys, rebuy_end_level, current_level, blind_structure, allows_addon, addon_amount, addon_chips, starting_chips'
        )
        .eq('id', tournamentId)
        .maybeSingle(),
      supabase
        .from('commander_tournament_entries')
        .select(
          'id, tournament_id, player_id, player_name, table_number, seat_number, status, current_chips, rebuy_count, addon_taken, metadata'
        )
        .eq('id', entryId)
        .eq('tournament_id', tournamentId)
        .maybeSingle(),
    ]);

    if (tErr || eErr) {
      const dbErr = tErr || eErr;
      console.error('[tournaments/entries/runner-request] lookup error:', dbErr.message || dbErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Tournament Entry' },
      });
    }

    if (!tournament) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
      });
    }

    if (String(tournament.venue_id) !== String(caller.venueId)) {
      return res.status(403).json({
        success: false,
        error: { code: 'VENUE_MISMATCH', message: 'Tournament Belongs To A Different Venue' },
      });
    }

    if (['completed', 'cancelled'].includes(String(tournament.status || '').toLowerCase())) {
      return res.status(409).json({
        success: false,
        error: { code: 'TOURNAMENT_CLOSED', message: 'Cannot Request A Runner For A Closed Tournament' },
      });
    }

    if (runnerType === 'rebuy_runner' && !tournament.allows_rebuys) {
      return res.status(400).json({
        success: false,
        error: { code: 'NOT_ALLOWED', message: 'Rebuys Are Not Allowed In This Tournament' },
      });
    }

    if (runnerType === 'addon_runner' && !tournament.allows_addon) {
      return res.status(400).json({
        success: false,
        error: { code: 'NOT_ALLOWED', message: 'Add-Ons Are Not Allowed In This Tournament' },
      });
    }

    if (!entry) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Tournament Entry Not Found' },
      });
    }

    if (caller.access === 'device') {
      if (entry.table_number == null) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'SEAT_NOT_ASSIGNED',
            message: 'Player Must Be Assigned A Table For A Tablet Runner Request',
          },
        });
      }
      if (denyWrongDeviceTable(res, caller, entry.table_number)) return;
    }

    if (runnerType === 'rebuy_runner') {
      if (tournament.rebuy_end_level != null) {
        const currentLevel = Number(tournament.current_level) || 0;
        const blindRows = parseBlindStructure(tournament.blind_structure);
        const playLevel =
          blindRows.length > 0 && currentLevel >= blindRows.length
            ? displayPlayLevelNumber(blindRows, blindRows.length - 1) + (currentLevel - (blindRows.length - 1))
            : displayPlayLevelNumber(tournament.blind_structure, currentLevel);
        if (playLevel > Number(tournament.rebuy_end_level)) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'REBUY_PERIOD_ENDED',
              message: `Rebuys Closed After Level ${tournament.rebuy_end_level}`,
            },
          });
        }
      }
      if (entry.status === 'eliminated' || entry.status === 'busted') {
        return res.status(400).json({
          success: false,
          error: {
            code: 'ENTRY_NOT_ELIGIBLE',
            message: 'Player Is Eliminated - Use Re-Entry Instead Of Rebuy Runner',
          },
        });
      }
      if (!REBUY_ELIGIBLE_STATUSES.has(entry.status)) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'ENTRY_NOT_ELIGIBLE',
            message: `Cannot Request A Rebuy Runner For An Entry With Status ${entry.status}`,
          },
        });
      }
      if (tournament.max_rebuys != null && Number(entry.rebuy_count || 0) >= Number(tournament.max_rebuys)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'MAX_REBUYS_REACHED',
            message: `Maximum Rebuys (${tournament.max_rebuys}) Reached For This Player`,
          },
        });
      }
    }

    if (runnerType === 'addon_runner') {
      if (!ADDON_ELIGIBLE_STATUSES.has(entry.status)) {
        return res.status(409).json({
          success: false,
          error: {
            code: 'ENTRY_NOT_ELIGIBLE',
            message: `Cannot Request An Add-On Runner For An Entry With Status ${entry.status}`,
          },
        });
      }
      if (entry.addon_taken === true) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'ADDON_ALREADY_TAKEN',
            message: 'Player Has Already Taken Their Add-On',
          },
        });
      }
    }

    // Deduplicate against any existing open runner request for this entry and tournament.
    // Strictly filtered in SQL by venue_id + request_type='chips' + open status + details->>entry_id + details->>tournament_id.
    const { data: openRequests, error: openErr } = await supabase
      .from('commander_service_requests')
      .select('*')
      .eq('venue_id', tournament.venue_id)
      .eq('request_type', 'chips')
      .in('status', OPEN_REQUEST_STATUSES)
      .eq('details->>entry_id', String(entryId))
      .eq('details->>tournament_id', String(tournamentId))
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(20);

    if (openErr) {
      console.error('[tournaments/entries/runner-request] duplicate lookup error:', openErr.message || openErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Check Existing Runner Requests' },
      });
    }

    const existing =
      (openRequests || []).find((row) => {
        const d = row?.details && typeof row.details === 'object' ? row.details : {};
        const storedRunnerType = d.runner_type || d.requested_type || row.request_type;
        return (
          String(d.entry_id || '') === String(entryId) &&
          String(d.tournament_id || '') === String(tournamentId) &&
          String(storedRunnerType || '') === runnerType
        );
      }) || null;

    if (existing) {
      return res.status(200).json({
        success: true,
        data: {
          request: {
            ...existing,
            runner_type: runnerType,
          },
          deduplicated: true,
        },
      });
    }

    const amount =
      runnerType === 'rebuy_runner'
        ? rebuyPrice(tournament)
        : Number(tournament.addon_amount || 0);
    const chips =
      runnerType === 'rebuy_runner'
        ? Number(tournament.rebuy_chips || tournament.starting_chips || 0)
        : Number(tournament.addon_chips || tournament.starting_chips || 0);

    const userNotes = sanitizeNotes(body.notes);
    const runnerLabel = runnerType === 'rebuy_runner' ? 'Rebuy Runner' : 'Add-On Runner';
    const seatSuffix =
      entry.table_number != null
        ? ` (Table ${entry.table_number}${entry.seat_number != null ? ` Seat ${entry.seat_number}` : ''})`
        : '';
    const defaultNote = `${runnerLabel} — ${entry.player_name || 'Player'}${seatSuffix}`;
    const sanitizedNotes = userNotes || defaultNote;
    const idempotencyKey = readIdempotencyKey(
      req,
      body,
      `runner:${tournament.id}:${entry.id}:${runnerType}`
    );

    // commander_service_requests.request_type CHECK allows:
    //   ('food', 'drink', 'chips', 'table_change', 'cashout', 'floor', 'other')
    // and commander_service_requests.priority is INTEGER (default 0).
    const { data: created, error: insertErr } = await supabase
      .from('commander_service_requests')
      .insert({
        venue_id: tournament.venue_id,
        player_id: entry.player_id || null,
        request_type: 'chips',
        status: 'pending',
        priority: HIGH_PRIORITY_LEVEL,
        notes: sanitizedNotes,
        details: {
          runner_type: runnerType,
          requested_type: runnerType,
          idempotency_key: idempotencyKey,
          tournament_id: tournament.id,
          tournament_name: tournament.name || null,
          entry_id: entry.id,
          table_number: entry.table_number ?? null,
          seat_number: entry.seat_number ?? null,
          player_name: entry.player_name || null,
          amount,
          chips,
          priority_label: 'high',
          requested_by: caller.label,
          requested_by_staff_id: caller.staffId || null,
          source: caller.access === 'device' ? 'table_tablet' : 'dealer_tablet',
        },
      })
      .select()
      .maybeSingle();

    if (insertErr || !created) {
      console.error(
        '[tournaments/entries/runner-request] insert failed:',
        insertErr?.message || insertErr || 'missing row'
      );
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Create Runner Request' },
      });
    }

    // Post-insert concurrent double-tap reconciliation: if two simultaneous requests
    // raced past the pre-check, keep only the oldest open ticket and cleanly delete
    // our duplicate row before auditing or broadcasting.
    const { data: postOpenRows, error: postOpenErr } = await supabase
      .from('commander_service_requests')
      .select('*')
      .eq('venue_id', tournament.venue_id)
      .eq('request_type', 'chips')
      .in('status', OPEN_REQUEST_STATUSES)
      .eq('details->>entry_id', String(entryId))
      .eq('details->>tournament_id', String(tournamentId))
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(20);

    if (postOpenErr) {
      console.warn('[tournaments/entries/runner-request] post-insert dedupe check warning:', postOpenErr.message || postOpenErr);
    } else {
      const matchingOpen = (postOpenRows || []).filter((row) => {
        const d = row?.details && typeof row.details === 'object' ? row.details : {};
        const storedRunnerType = d.runner_type || d.requested_type || row.request_type;
        return (
          String(d.entry_id || '') === String(entryId) &&
          String(d.tournament_id || '') === String(tournamentId) &&
          String(storedRunnerType || '') === runnerType
        );
      });
      const winner = matchingOpen[0] || null;
      if (winner && String(winner.id) !== String(created.id)) {
        const { error: cleanupErr } = await supabase
          .from('commander_service_requests')
          .delete()
          .eq('id', created.id)
          .eq('venue_id', tournament.venue_id);
        if (cleanupErr) {
          console.warn('[tournaments/entries/runner-request] duplicate cleanup warning:', cleanupErr.message || cleanupErr);
        }
        return res.status(200).json({
          success: true,
          data: {
            request: {
              ...winner,
              runner_type: runnerType,
            },
            deduplicated: true,
          },
        });
      }
    }

    try {
      const auditActor = await resolveAuditActor(
        supabase,
        caller.access === 'device' ? { isDevice: true } : caller.staff
      );
      const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
        venue_id: tournament.venue_id,
        staff_id: auditActor.staffId,
        user_id: auditActor.userId,
        actor_type: auditActor.actorType,
        actor_name: caller.label,
        action:
          runnerType === 'rebuy_runner'
            ? 'tournament_rebuy_runner_requested'
            : 'tournament_addon_runner_requested',
        action_category: 'tournament',
        target_type: 'commander_tournament_entries',
        target_id: String(entry.id),
        target_name: entry.player_name || null,
        metadata: {
          tournament_id: tournamentId,
          table_number: entry.table_number ?? null,
          seat_number: entry.seat_number ?? null,
          runner_type: runnerType,
          service_request_id: created.id,
          amount,
          chips,
          actor_access: caller.access,
        },
      });
      if (auditErr) {
        console.warn('[tournaments/entries/runner-request] audit warning:', auditErr.message || auditErr);
      }
    } catch (auditErr) {
      console.warn('[tournaments/entries/runner-request] audit warning:', auditErr?.message || auditErr);
    }

    broadcastTableSync({
      venueId: tournament.venue_id,
      tournamentId,
      tableNumber: entry.table_number ?? null,
      reason: 'runner_request',
    });

    return res.status(201).json({
      success: true,
      data: {
        request: {
          ...created,
          runner_type: runnerType,
        },
        deduplicated: false,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error /tournaments/entries/runner-request]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
