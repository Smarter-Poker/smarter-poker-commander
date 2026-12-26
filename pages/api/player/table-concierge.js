/**
 * Table-Side QR Player Concierge API
 * GET   /api/commander/player/table-concierge?venue_id=...(&table_number=...)
 * POST  /api/commander/player/table-concierge
 * PATCH /api/commander/player/table-concierge
 *
 * Auth: PUBLIC
 * - GET & POST are public player table-side QR legs (rate-limited, non-PII, table-verified).
 * - PATCH staff status transitions ('acknowledged' | 'completed' | 'cancelled') enforce
 *   guardStaff + denyCrossVenue and write audit records to commander_audit_logs.
 *
 * Persists queue entries inside commander_venue_settings.desk_customization.tc_config.concierge_queue
 * (bounded to the latest 100 entries, with 60-second duplicate deduplication per table+seat+type).
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  CONCIERGE_REQUEST_TYPES,
  getConciergeRequestType,
  validateConciergeRequest,
  estimateConciergeEtaMinutes,
  prioritizeConciergeQueue,
} from '../../../src/lib/commander/tableConcierge';
import { normalizeAuditCategory } from '../../../src/lib/commander/auditCategory';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';
import {
  resolveTableTabletCaller,
  denyWrongDeviceTable,
  broadcastTableSync,
} from '../../../src/lib/commander/tableTabletAuth';
import { resolveFloorCaller } from '../../../src/lib/commander/deviceCredential';

const MAX_QUEUE_ENTRIES = 100;
const DEDUPE_WINDOW_MS = 60 * 1000;
const VALID_STAFF_STATUSES = new Set(['acknowledged', 'completed', 'cancelled']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('player/table-concierge');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parsePositiveInt(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function extractConciergeQueue(deskCustomization) {
  const desk =
    deskCustomization && typeof deskCustomization === 'object' ? deskCustomization : {};
  const tcConfig =
    desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
  return Array.isArray(tcConfig.concierge_queue) ? tcConfig.concierge_queue : [];
}

/**
 * Strict non-PII projection for every concierge queue item returned to clients.
 * Never exposes player phone, email, name, IP address, or member identifiers.
 */
function sanitizeConciergeItem(item, activeBacklogCount = 0, { trusted = false } = {}) {
  if (!item || typeof item !== 'object') return null;
  const typeMeta = getConciergeRequestType(item.request_type);
  const etaMinutes = Number.isFinite(Number(item.eta_minutes))
    ? Math.max(1, Math.round(Number(item.eta_minutes)))
    : estimateConciergeEtaMinutes(item.request_type, activeBacklogCount);

  const shaped = {
    id: String(item.id || ''),
    venue_id: parsePositiveInt(item.venue_id),
    table_number: parsePositiveInt(item.table_number),
    seat_number: parsePositiveInt(item.seat_number),
    request_type: typeMeta ? typeMeta.key : String(item.request_type || 'floor_ruling'),
    label: typeMeta ? typeMeta.label : String(item.label || 'Floor Assistance'),
    category: typeMeta ? typeMeta.category : String(item.category || 'floor'),
    priority: Number.isFinite(Number(item.priority))
      ? Number(item.priority)
      : (typeMeta ? typeMeta.priority : 2),
    status: String(item.status || 'pending').trim().toLowerCase(),
    eta_minutes: etaMinutes,
    created_at: item.created_at || null,
    updated_at: item.updated_at || null,
    acknowledged_at: item.acknowledged_at || null,
    completed_at: item.completed_at || null,
    cancelled_at: item.cancelled_at || null,
  };

  if (trusted) {
    shaped.note = typeof item.note === 'string' ? item.note.slice(0, 140) : '';
    shaped.amount_usd = Number.isFinite(Number(item.amount_usd)) && Number(item.amount_usd) >= 0
      ? Math.round(Number(item.amount_usd) * 100) / 100
      : 0;
  }

  return shaped;
}

function isRapidDuplicate(existing, normalized, nowMs) {
  if (!existing || typeof existing !== 'object') return false;
  const status = String(existing.status || '').trim().toLowerCase();
  if (status !== 'pending' && status !== 'acknowledged') return false;
  if (Number(existing.table_number) !== normalized.table_number) return false;
  const existingSeat = existing.seat_number == null ? null : Number(existing.seat_number);
  const nextSeat = normalized.seat_number == null ? null : Number(normalized.seat_number);
  if (existingSeat !== nextSeat) return false;
  if (String(existing.request_type || '').trim().toLowerCase() !== normalized.request_type) {
    return false;
  }
  const createdMs = Date.parse(String(existing.created_at || ''));
  if (!Number.isFinite(createdMs)) return false;
  return nowMs - createdMs >= 0 && nowMs - createdMs < DEDUPE_WINDOW_MS;
}

async function writeConciergeAudit(supabase, { venueId, staff, caller, action, requestId, metadata }) {
  try {
    let staffId = null;
    let userId = staff?.user_id || staff?.linked_user_id || null;
    if (staff?.id) {
      const { data: staffRow, error: staffErr } = await supabase
        .from('commander_staff')
        .select('id')
        .eq('id', staff.id)
        .maybeSingle();
      if (staffErr) {
        console.error('[TableConcierge] Staff lookup error:', staffErr.message || staffErr);
      }
      if (staffRow?.id) {
        staffId = staffRow.id;
      } else if (!userId) {
        userId = staff.id;
      }
    }

    const { error: auditErr } = await supabase.from('commander_audit_logs').insert({
      venue_id: venueId,
      staff_id: staffId,
      user_id: userId,
      actor_type: caller?.access === 'device' ? 'system' : 'staff',
      action,
      action_category: normalizeAuditCategory('floor'),
      target_type: 'table_concierge_request',
      target_id: String(requestId),
      metadata: {
        access: caller?.access === 'device' ? 'device' : 'staff',
        category_detail: 'floor',
        ...metadata,
        staff_role: caller?.role || staff?.role || 'staff',
      },
    });
    if (auditErr) {
      console.error('[TableConcierge] Audit insert error:', auditErr.message || auditErr);
    }
  } catch (err) {
    console.error('[TableConcierge] Audit exception:', err?.message || err);
  }
}

// Per table: 10 new requests in 10 minutes (a full table asking for chips,
// service and a floor call stays under it). Per room: 60 in 10 minutes, so
// no run of tables can push the room's 100-entry queue over.
export const CONCIERGE_LIMITS = Object.freeze({
  table: { endpoint: 'player/table-concierge:table', max: 10, windowMinutes: 10, lockoutMinutes: 10 },
  room: { endpoint: 'player/table-concierge:room', max: 60, windowMinutes: 10, lockoutMinutes: 10 },
});

/** { ok: true } | { ok: false, retry } | { unavailable: true } */
async function conciergeDurableLimit(supabase, venueId, tableNumber) {
  try {
    let worst = 0;
    for (const [identifier, limit] of [
      [`table:${venueId}:${tableNumber}`, CONCIERGE_LIMITS.table],
      [`room:${venueId}`, CONCIERGE_LIMITS.room],
    ]) {
      const { data, error } = await supabase.rpc('fn_rate_limit_hit', {
        p_identifier: identifier,
        p_endpoint: limit.endpoint,
        p_max_requests: limit.max,
        p_window_minutes: limit.windowMinutes,
        p_lockout_minutes: limit.lockoutMinutes,
      });
      if (error || !data || typeof data.allowed !== 'boolean') {
        console.error('[TableConcierge] limiter unavailable:', error?.message || error || 'no answer');
        return { unavailable: true };
      }
      if (data.allowed === false) worst = Math.max(worst, Number(data.retry_after) || limit.lockoutMinutes * 60);
    }
    return worst > 0 ? { ok: false, retry: worst } : { ok: true };
  } catch (e) {
    console.error('[TableConcierge] limiter unavailable:', e?.message || e);
    return { unavailable: true };
  }
}

// Auth: PUBLIC (GET/POST player QR table-side requests; PATCH guarded by guardStaff + denyCrossVenue)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (req.method === 'POST' || req.method === 'PATCH') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const supabase = getSupabase();

    // ── GET: Sanitized non-PII active queue status (venue-wide or single table) ──
    if (req.method === 'GET') {
      const venueId = parsePositiveInt(req.query?.venue_id);
      if (!venueId) {
        return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
      }

      const rawTable = req.query?.table_number;
      let tableFilter = null;
      if (rawTable !== undefined && rawTable !== null && String(rawTable).trim() !== '') {
        tableFilter = parsePositiveInt(rawTable);
        if (!tableFilter) {
          return res.status(400).json({ success: false, error: 'Valid Table Number Is Required' });
        }
      }

      const floorCaller = await resolveFloorCaller(req, supabase);
      if (floorCaller.kind === 'error') {
        return res.status(floorCaller.error.status).json({ success: false, error: floorCaller.error });
      }
      const isTrustedReader = (floorCaller.kind === 'staff' && String(floorCaller.staff?.venue_id) === String(venueId))
        || (floorCaller.kind === 'device'
          && floorCaller.device?.kind === 'tablet'
          && String(floorCaller.device?.venue_id) === String(venueId)
          && (tableFilter === null || Number(floorCaller.device?.table_number) === Number(tableFilter)));

      const { data: settingsRow, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', venueId)
        .maybeSingle();

      if (settingsErr) {
        console.error('[TableConcierge] Settings read error:', settingsErr.message || settingsErr);
        return res.status(500).json({ success: false, error: 'Database Error' });
      }

      const rawQueue = extractConciergeQueue(settingsRow?.desk_customization);
      const activeVenueQueue = prioritizeConciergeQueue(rawQueue);
      const filteredActive = tableFilter
        ? activeVenueQueue.filter((item) => Number(item.table_number) === tableFilter)
        : activeVenueQueue;

      const sanitized = filteredActive
        .map((item) => sanitizeConciergeItem(item, activeVenueQueue.length, { trusted: isTrustedReader }))
        .filter(Boolean);

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          table_number: tableFilter,
          requests: sanitized,
          total_active: sanitized.length,
          venue_pending_count: activeVenueQueue.length,
          request_types: CONCIERGE_REQUEST_TYPES,
        },
      });
    }

    // ── POST: Public player QR table-side service request submission ──
    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const validation = validateConciergeRequest({
        venue_id: body.venue_id,
        table_number: body.table_number,
        seat_number: body.seat_number,
        request_type: body.request_type,
        note: body.note ?? body.notes ?? '',
        amount_usd: body.amount_usd ?? 0,
      });

      if (!validation.valid) {
        return res.status(400).json({ success: false, error: validation.error });
      }

      const normalized = validation.normalized;

      // Confirm the table exists at this venue before accepting public QR writes
      const { data: tableRow, error: tableErr } = await supabase
        .from('commander_tables')
        .select('id, table_number, venue_id')
        .eq('venue_id', normalized.venue_id)
        .eq('table_number', normalized.table_number)
        .maybeSingle();

      if (tableErr) {
        console.error('[TableConcierge] Table lookup error:', tableErr.message || tableErr);
        return res.status(500).json({ success: false, error: 'Database Error' });
      }
      if (!tableRow) {
        return res.status(404).json({ success: false, error: 'Table Not Found At This Venue' });
      }

      // 2026-12-10 route audit (CMD-J): this POST is public (the table QR) and
      // its only limit was in memory per network address, so anyone could
      // fill the room's 100-entry queue (pushing real requests out) from many
      // addresses or server instances. New requests are counted in Postgres
      // (fn_rate_limit_hit) per table and per room before the queue is read.
      // When the limiter cannot answer, the request is refused.
      const limited = await conciergeDurableLimit(supabase, normalized.venue_id, normalized.table_number);
      if (limited.unavailable) {
        return res.status(503).json({ success: false, error: 'Could Not Take The Request Right Now, Please Ask The Floor' });
      }
      if (!limited.ok) {
        res.setHeader('Retry-After', String(limited.retry));
        return res.status(429).json({ success: false, error: 'Too Many Requests From This Table, A Floor Person Is On The Way' });
      }

      const { data: settingsRow, error: settingsErr } = await supabase
        .from('commander_venue_settings')
        .select(DESK_VERSION_COLUMNS)
        .eq('venue_id', normalized.venue_id)
        .maybeSingle();

      if (settingsErr) {
        console.error('[TableConcierge] Settings read error:', settingsErr.message || settingsErr);
        return res.status(500).json({ success: false, error: 'Database Error' });
      }

      const currentDesk =
        settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
          ? { ...settingsRow.desk_customization }
          : {};
      const currentTcConfig =
        currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
          ? { ...currentDesk.tc_config }
          : {};
      const existingQueue = extractConciergeQueue(currentDesk);
      const activeBefore = prioritizeConciergeQueue(existingQueue);
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      // Dedupe rapid duplicate submissions from the same table + seat + type within 60s
      const existingDup = existingQueue.find((entry) =>
        isRapidDuplicate(entry, normalized, nowMs)
      );
      if (existingDup) {
        const sanitizedDup = sanitizeConciergeItem(existingDup, activeBefore.length);
        const tableActive = activeBefore
          .filter((item) => Number(item.table_number) === normalized.table_number)
          .map((item) => sanitizeConciergeItem(item, activeBefore.length))
          .filter(Boolean);

        return res.status(200).json({
          success: true,
          duplicate: true,
          data: {
            request: sanitizedDup,
            eta_minutes: sanitizedDup.eta_minutes,
            requests: tableActive,
            total_active: tableActive.length,
            venue_pending_count: activeBefore.length,
          },
        });
      }

      const etaMinutes = estimateConciergeEtaMinutes(
        normalized.request_type,
        activeBefore.length
      );

      const newEntry = {
        id: crypto.randomUUID(),
        venue_id: normalized.venue_id,
        table_number: normalized.table_number,
        seat_number: normalized.seat_number,
        request_type: normalized.request_type,
        label: normalized.label,
        category: normalized.category,
        priority: normalized.priority,
        note: normalized.note,
        amount_usd: normalized.amount_usd,
        status: 'pending',
        eta_minutes: etaMinutes,
        created_at: nowIso,
        updated_at: nowIso,
      };

      const boundedQueue = [...existingQueue, newEntry].slice(-MAX_QUEUE_ENTRIES);
      // 2026-12-10 (lane CMD-RPC): one key, patched under the row lock onto the
      // version read (the new value was computed from it; 409 when another save
      // landed in between). The rest of desk_customization is not rewritten.
      const deskSave = await patchDeskKeyIfUnchanged(supabase, {
        venueId: normalized.venue_id,
        readRow: settingsRow || null,
        path: ['tc_config', 'concierge_queue'],
        value: boundedQueue,
        updatedBy: null,
      });
      if (deskSave.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
      const upsertErr = deskSave.error || null;

      if (upsertErr) {
        console.error('[TableConcierge] Persist create error:', upsertErr.message || upsertErr);
        return res.status(500).json({ success: false, error: 'Database Error' });
      }

      const activeAfter = prioritizeConciergeQueue(boundedQueue);
      const tableActive = activeAfter
        .filter((item) => Number(item.table_number) === normalized.table_number)
        .map((item) => sanitizeConciergeItem(item, activeAfter.length))
        .filter(Boolean);

      return res.status(201).json({
        success: true,
        duplicate: false,
        data: {
          request: sanitizeConciergeItem(newEntry, activeAfter.length),
          eta_minutes: etaMinutes,
          requests: tableActive,
          total_active: tableActive.length,
          venue_pending_count: activeAfter.length,
        },
      });
    }

    // ── PATCH: Staff-only status transition ('acknowledged' | 'completed' | 'cancelled') ──
    const caller = await resolveTableTabletCaller(req, res, supabase, { allowDevice: false });
    if (!caller.ok) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const requestedVenueId = parsePositiveInt(body.venue_id ?? req.query?.venue_id ?? caller.venueId);
    if (!requestedVenueId) {
      return res.status(400).json({ success: false, error: 'Valid Venue ID Is Required' });
    }

    if (denyCrossVenue(res, { venue_id: caller.venueId }, { venue_id: requestedVenueId }, 'Table Concierge')) return;

    const requestId = String(body.request_id || body.id || '').trim();
    if (!requestId) {
      return res.status(400).json({ success: false, error: 'Concierge Request ID Is Required' });
    }

    const nextStatus = String(body.status || '').trim().toLowerCase();
    if (!VALID_STAFF_STATUSES.has(nextStatus)) {
      return res.status(400).json({ success: false, error: 'Invalid Concierge Status Update' });
    }

    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', requestedVenueId)
      .maybeSingle();

    if (settingsErr) {
      console.error('[TableConcierge] Settings read error:', settingsErr.message || settingsErr);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const existingQueue = extractConciergeQueue(currentDesk);
    const idx = existingQueue.findIndex((item) => String(item?.id) === requestId);

    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Concierge Request Not Found' });
    }

    const nowIso = new Date().toISOString();
    const existingItem = existingQueue[idx];

    // Paired table devices can ONLY update concierge requests belonging to their own table.
    if (denyWrongDeviceTable(res, caller, existingItem.table_number)) return;

    const updatedItem = {
      ...existingItem,
      status: nextStatus,
      updated_at: nowIso,
      handled_by_staff_id: caller.staffId || null,
      ...(nextStatus === 'acknowledged' ? { acknowledged_at: nowIso } : {}),
      ...(nextStatus === 'completed' ? { completed_at: nowIso } : {}),
      ...(nextStatus === 'cancelled' ? { cancelled_at: nowIso } : {}),
    };

    const nextQueue = existingQueue.slice();
    nextQueue[idx] = updatedItem;
    const boundedQueue = nextQueue.slice(-MAX_QUEUE_ENTRIES);

    // 2026-12-10 (lane CMD-RPC): one key, patched under the row lock onto the
    // version read (the new value was computed from it; 409 when another save
    // landed in between). The rest of desk_customization is not rewritten.
    const deskSave = await patchDeskKeyIfUnchanged(supabase, {
      venueId: requestedVenueId,
      readRow: settingsRow || null,
      path: ['tc_config', 'concierge_queue'],
      value: boundedQueue,
      updatedBy: caller.staffId || null,
    });
    if (deskSave.conflict) return res.status(409).json(DESK_CONFLICT_BODY);
    const upsertErr = deskSave.error || null;

    if (upsertErr) {
      console.error('[TableConcierge] Persist update error:', upsertErr.message || upsertErr);
      return res.status(500).json({ success: false, error: 'Database Error' });
    }

    await writeConciergeAudit(supabase, {
      venueId: requestedVenueId,
      staff: caller.staff,
      caller,
      action: `table_concierge_${nextStatus}`,
      requestId: updatedItem.id,
      metadata: {
        table_number: updatedItem.table_number,
        seat_number: updatedItem.seat_number ?? null,
        request_type: updatedItem.request_type,
        status: nextStatus,
        amount_usd: updatedItem.amount_usd ?? 0,
      },
    });

    broadcastTableSync({
      venueId: requestedVenueId,
      tableNumber: updatedItem.table_number,
      reason: `concierge_${nextStatus}`,
    });

    const activeAfter = prioritizeConciergeQueue(boundedQueue);
    const sanitizedActive = activeAfter
      .map((item) => sanitizeConciergeItem(item, activeAfter.length, { trusted: true }))
      .filter(Boolean);

    return res.status(200).json({
      success: true,
      data: {
        request: sanitizeConciergeItem(updatedItem, activeAfter.length, { trusted: true }),
        requests: sanitizedActive,
        total_active: sanitizedActive.length,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.error('[TableConcierge] Error reporter failed:', _loggingErr?.message || _loggingErr);
    }
    console.error('[TableConcierge] Unhandled error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
