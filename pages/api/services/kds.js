/**
 * Dedicated Kitchen / Bar / Chip-Runner Bump-Screen KDS API (P4-20)
 * GET   /api/commander/services/kds?venue_id=...
 * PATCH /api/commander/services/kds
 *
 * Cross-references `commander_table_seats` (`member_id = player_id` or `player_id`)
 * on read so any patron who moved tables or seats after ordering is automatically
 * rerouted (`effective_table_number`, `effective_seat_number`, `rerouted: true`).
 * Advances `kds_status` across `'queued' -> 'preparing' -> 'dispatched' -> 'delivered'`
 * with `prep_started_at` / `delivered_at` timestamps and Realtime venue pulse.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { recordStaffAction } from '../../../src/lib/commander/staffAudit';
import { fireServerVenuePulse } from '../../../src/lib/commander/venueRealtimePulse';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  extractServiceRequestRerouteBadge,
  formatServiceRerouteLabel,
} from '../../../src/lib/commander/serviceRequestReroute';

export const KDS_STAGE_ORDER = ['queued', 'preparing', 'dispatched', 'delivered'];
const NEXT_KDS_STAGE = {
  queued: 'preparing',
  preparing: 'dispatched',
  dispatched: 'delivered',
};
const TERMINAL_SERVICE_STATUSES = new Set(['completed', 'cancelled', 'delivered']);
const INACTIVE_SEAT_STATUSES = new Set(['empty', 'closed', 'released', 'left', 'inactive']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('services/kds');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function normalizeKdsStage(rawStage, fallbackStatus = '') {
  const clean = String(rawStage || '').trim().toLowerCase();
  if (KDS_STAGE_ORDER.includes(clean)) return clean;
  const st = String(fallbackStatus || '').trim().toLowerCase();
  if (st === 'completed' || st === 'delivered') return 'delivered';
  if (st === 'preparing' || st === 'in_progress') return 'preparing';
  return 'queued';
}

export function classifyKdsSlaBadge(ageMinutes) {
  const mins = Math.max(0, Number(ageMinutes) || 0);
  if (mins > 10) return { bucket: '>10m', tone: 'overdue', overdue: true };
  if (mins >= 5) return { bucket: '5-10m', tone: 'elevated', overdue: false };
  return { bucket: '<5m', tone: 'normal', overdue: false };
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET' && req.method !== 'PATCH' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'PATCH', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method === 'GET') {
      return handleGet(req, res, staff);
    }
    return handlePatch(req, res, staff);
  } catch (err) {
    try { reportApiError(err, req); } catch (_e) { /* ignore */ }
    console.error('[services/kds] unexpected error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

async function handleGet(req, res, staff) {
  const venueId = req.query?.venue_id ?? staff.venue_id;
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'venue_id Is Required' },
    });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Kitchen And Runner KDS')) return;

  const stationFilter = String(req.query?.station || 'all').trim().toLowerCase();
  const sb = getSupabase();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { data: rawRows, error } = await sb
    .from('commander_service_requests')
    .select('id, venue_id, game_id, seat_id, player_id, request_type, status, priority, details, notes, menu_items, subtotal_cents, comp_deducted_cents, cash_due_cents, kds_status, prep_started_at, delivered_at, table_number, seat_number, rerouted_at, rerouted_from_table, created_at')
    .eq('venue_id', venueId)
    .limit(250);

  if (error) {
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Load KDS Service Tickets' },
    });
  }

  const activeRows = (Array.isArray(rawRows) ? rawRows : []).filter((row) => {
    if (!row) return false;
    const st = String(row.status || '').trim().toLowerCase();
    if (TERMINAL_SERVICE_STATUSES.has(st)) return false;
    const kds = normalizeKdsStage(row.kds_status, row.status);
    if (kds === 'delivered') return false;
    const rType = String(row.request_type || '').trim().toLowerCase();
    if (stationFilter === 'kitchen' || stationFilter === 'fnb') {
      return rType === 'food' || rType === 'drink';
    }
    if (stationFilter === 'runner' || stationFilter === 'chips') {
      return rType === 'chips' || rType === 'cashout';
    }
    return true;
  });

  // Cross-reference live patron seats in commander_table_seats, bridging commander_members.user_id -> member_id
  const playerIds = [
    ...new Set(
      activeRows
        .map((r) => {
          const uid = r.player_id ?? r.details?.player_id;
          return uid ? String(uid).trim() : '';
        })
        .filter(Boolean)
    ),
  ];
  const explicitMemberIds = [
    ...new Set(
      activeRows
        .map((r) => (r.details?.member_id ? String(r.details.member_id).trim() : ''))
        .filter(Boolean)
    ),
  ];

  const memberIdByUserId = new Map();
  if (playerIds.length > 0) {
    try {
      const { data: memberRows, error: memberErr } = await sb
        .from('commander_members')
        .select('id, user_id')
        .eq('venue_id', venueId)
        .in('user_id', playerIds)
        .limit(250);
      if (!memberErr && Array.isArray(memberRows)) {
        for (const m of memberRows) {
          if (m?.user_id && m?.id) {
            memberIdByUserId.set(String(m.user_id).trim(), String(m.id).trim());
          }
        }
      }
    } catch {
      // Non-fatal in lightweight test mocks without commander_members
    }
  }

  const liveSeatByPatronId = new Map();
  if (playerIds.length > 0 || explicitMemberIds.length > 0) {
    try {
      const { data: seatRows, error: seatErr } = await sb
        .from('commander_table_seats')
        .select('venue_id, member_id, player_name, table_number, seat_number, status')
        .eq('venue_id', venueId)
        .limit(500);
      if (!seatErr && Array.isArray(seatRows)) {
        for (const s of seatRows) {
          if (!s || s.table_number == null) continue;
          const sStatus = String(s.status || 'occupied').trim().toLowerCase();
          if (INACTIVE_SEAT_STATUSES.has(sStatus)) continue;
          if (s.member_id) liveSeatByPatronId.set(String(s.member_id).trim(), s);
        }
      }
    } catch {
      // Non-fatal in lightweight test mocks without commander_table_seats
    }
  }

  const enriched = [];
  for (const row of activeRows) {
    const details =
      row.details && typeof row.details === 'object' && !Array.isArray(row.details)
        ? row.details
        : {};
    const isUnseated = Boolean(details.unseated);
    const rawTable = isUnseated ? null : (row.table_number ?? details.table_number ?? null);
    const rawSeat = isUnseated ? null : (row.seat_number ?? details.seat_number ?? null);

    let effectiveTable = rawTable != null && Number(rawTable) > 0 ? Number(rawTable) : null;
    let effectiveSeat = rawSeat != null && Number(rawSeat) > 0 ? Number(rawSeat) : null;
    let reroutedFromTable =
      row.rerouted_from_table != null
        ? Number(row.rerouted_from_table)
        : (details.previous_table_number != null
            ? Number(details.previous_table_number)
            : (details.last_table_number != null ? Number(details.last_table_number) : null));
    let reroutedAt = row.rerouted_at || details.rerouted_at || null;
    let wasAutoReroutedNow = false;
    let autoRerouteLabel = null;

    const patronUserId = row.player_id
      ? String(row.player_id).trim()
      : (details.player_id ? String(details.player_id).trim() : '');
    const bridgedMemberId =
      (details.member_id ? String(details.member_id).trim() : '')
      || (patronUserId ? memberIdByUserId.get(patronUserId) || '' : '');
    const liveSeat = !isUnseated
      ? ((bridgedMemberId ? liveSeatByPatronId.get(bridgedMemberId) : null)
          || (patronUserId ? liveSeatByPatronId.get(patronUserId) : null)
          || null)
      : null;

    if (liveSeat && Number(liveSeat.table_number) > 0) {
      const liveTableNum = Number(liveSeat.table_number);
      const liveSeatNum = liveSeat.seat_number != null ? Number(liveSeat.seat_number) : effectiveSeat;
      const movedTable = effectiveTable !== null && liveTableNum !== effectiveTable;
      const movedSeat = effectiveTable !== null && liveTableNum === effectiveTable && effectiveSeat !== null && liveSeatNum !== effectiveSeat;

      if (movedTable || movedSeat) {
        const prevTableForLabel = effectiveTable;
        const prevSeatForLabel = effectiveSeat;
        if (movedTable && reroutedFromTable === null) {
          reroutedFromTable = effectiveTable;
        }
        autoRerouteLabel = formatServiceRerouteLabel({
          fromTableNumber: prevTableForLabel,
          fromSeatNumber: prevSeatForLabel,
          toTableNumber: liveTableNum,
          toSeatNumber: liveSeatNum,
        });
        effectiveTable = liveTableNum;
        effectiveSeat = liveSeatNum;
        reroutedAt = nowIso;
        wasAutoReroutedNow = true;
      } else if (effectiveTable === null) {
        effectiveTable = liveTableNum;
        effectiveSeat = liveSeatNum;
      }
    }

    if (wasAutoReroutedNow) {
      try {
        const { error: rerouteErr } = await sb
          .from('commander_service_requests')
          .update({
            table_number: effectiveTable,
            seat_number: effectiveSeat,
            rerouted_at: reroutedAt,
            details: {
              ...details,
              table_number: effectiveTable,
              seat_number: effectiveSeat,
              rerouted: true,
              reroute_label: autoRerouteLabel,
              rerouted_at: reroutedAt,
            },
            ...(reroutedFromTable !== null ? { rerouted_from_table: reroutedFromTable } : {}),
          })
          .eq('id', row.id)
          .eq('venue_id', venueId);
        if (rerouteErr) {
          console.warn('[services/kds] auto-reroute persistence warning:', rerouteErr.message || rerouteErr);
        }
      } catch {
        // Non-fatal persistence best-effort on read
      }
    }

    const createdMs = Date.parse(String(row.created_at || '')) || nowMs;
    const ageMinutes = Math.max(0, Math.floor((nowMs - createdMs) / 60000));
    const sla = classifyKdsSlaBadge(ageMinutes);
    const kdsStage = normalizeKdsStage(row.kds_status, row.status);
    const rerouteLabel = wasAutoReroutedNow
      ? autoRerouteLabel
      : extractServiceRequestRerouteBadge({
          ...row,
          table_number: effectiveTable,
          seat_number: effectiveSeat,
          rerouted_from_table: reroutedFromTable,
        });
    const isRerouted = Boolean(
      rerouteLabel
      || wasAutoReroutedNow
      || isUnseated
      || details.rerouted === true
      || (reroutedFromTable !== null && effectiveTable !== null && reroutedFromTable !== effectiveTable)
    );

    enriched.push({
      ...row,
      kds_status: kdsStage,
      effective_table_number: effectiveTable,
      effective_seat_number: effectiveSeat,
      unseated: isUnseated,
      rerouted: isRerouted,
      reroute_label: rerouteLabel || null,
      rerouted_from_table: reroutedFromTable,
      rerouted_at: reroutedAt,
      age_minutes: ageMinutes,
      sla_bucket: sla.bucket,
      sla_overdue: sla.overdue,
    });
  }

  enriched.sort((a, b) => {
    const priDiff = (Number(b.priority) || 0) - (Number(a.priority) || 0);
    if (priDiff !== 0) return priDiff;
    const tsA = Date.parse(String(a.created_at || '')) || 0;
    const tsB = Date.parse(String(b.created_at || '')) || 0;
    return tsA - tsB;
  });

  return res.status(200).json({
    success: true,
    data: {
      tickets: enriched,
      count: enriched.length,
    },
  });
}

async function handlePatch(req, res, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const ticketId = String(body.id || body.ticket_id || body.request_id || '').trim();
  if (!ticketId) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Ticket Id Is Required' },
    });
  }

  const sb = getSupabase();
  const { data: existing, error: fetchErr } = await sb
    .from('commander_service_requests')
    .select('*')
    .eq('id', ticketId)
    .maybeSingle();

  if (fetchErr) {
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Load Service Ticket' },
    });
  }
  if (!existing) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Service Ticket Not Found' },
    });
  }
  if (denyCrossVenue(res, staff, existing, 'Kitchen And Runner KDS')) return;

  const currentStage = normalizeKdsStage(existing.kds_status, existing.status);
  if (currentStage === 'delivered') {
    return res.status(200).json({
      success: true,
      data: {
        ticket: { ...existing, kds_status: 'delivered' },
        already_delivered: true,
      },
    });
  }

  let requestedStage = body.kds_status
    ? String(body.kds_status).trim().toLowerCase()
    : '';

  if (!requestedStage && body.status) {
    const rawStatus = String(body.status).trim().toLowerCase();
    if (rawStatus === 'completed' || rawStatus === 'delivered') {
      requestedStage = 'delivered';
    } else if (rawStatus === 'dispatched') {
      requestedStage = 'dispatched';
    } else if (rawStatus === 'preparing') {
      requestedStage = 'preparing';
    } else if (rawStatus === 'in_progress') {
      requestedStage = currentStage === 'queued' ? 'preparing' : (NEXT_KDS_STAGE[currentStage] || currentStage);
    }
  }

  if (!requestedStage) {
    requestedStage = NEXT_KDS_STAGE[currentStage];
  }

  if (!KDS_STAGE_ORDER.includes(requestedStage)) {
    return res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_KDS_STATUS',
        message: 'kds_status Must Be queued, preparing, dispatched, Or delivered',
      },
    });
  }

  const curIdx = KDS_STAGE_ORDER.indexOf(currentStage);
  const nextIdx = KDS_STAGE_ORDER.indexOf(requestedStage);
  if (nextIdx < curIdx) {
    return res.status(409).json({
      success: false,
      error: {
        code: 'INVALID_STAGE_TRANSITION',
        message: `Cannot Move KDS Ticket Backwards From ${currentStage} To ${requestedStage}`,
      },
    });
  }

  const nowIso = new Date().toISOString();
  const patch = {
    kds_status: requestedStage,
  };

  if (requestedStage === 'preparing' || (requestedStage === 'dispatched' && !existing.prep_started_at)) {
    patch.prep_started_at = existing.prep_started_at || nowIso;
    patch.status = 'in_progress';
  } else if (requestedStage === 'dispatched') {
    patch.status = 'in_progress';
  } else if (requestedStage === 'delivered') {
    patch.prep_started_at = existing.prep_started_at || nowIso;
    patch.delivered_at = nowIso;
    patch.status = 'completed';
  }

  const { data: updated, error: updErr } = await sb
    .from('commander_service_requests')
    .update(patch)
    .eq('id', existing.id)
    .eq('venue_id', existing.venue_id)
    .select('*')
    .maybeSingle();

  if (updErr || !updated) {
    return res.status(500).json({
      success: false,
      error: { code: 'DB_ERROR', message: 'Failed To Advance KDS Ticket' },
    });
  }

  const auditTable = existing.details?.unseated ? null : (existing.table_number ?? existing.details?.table_number ?? null);
  const auditSeat = existing.details?.unseated ? null : (existing.seat_number ?? existing.details?.seat_number ?? null);

  await recordStaffAction({
    staff,
    req,
    category: 'service',
    action: `kds_${requestedStage}`,
    targetType: 'commander_service_requests',
    targetId: existing.id,
    targetName: `${String(existing.request_type || 'service').toUpperCase()} Ticket`,
    tableNumber: auditTable,
    message: `Advanced KDS Ticket To ${requestedStage}`,
    detail: `Table ${auditTable || 'Unassigned'} Seat ${auditSeat || 'Unassigned'}`,
  });

  fireServerVenuePulse(existing.venue_id, ['services', 'tables']);

  return res.status(200).json({
    success: true,
    data: {
      ticket: updated,
      previous_kds_status: currentStage,
      kds_status: requestedStage,
    },
  });
}
