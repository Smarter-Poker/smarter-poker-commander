/**
 * Table Audit Drawer API (Staff-Only Unified Recent Activity Timeline)
 * GET /api/commander/tables/[id]/audit-drawer
 *
 * Strictly staff-authenticated (`guardStaff`, including 15-minute override PIN
 * sessions via `x-staff-session`; paired device credentials alone are ALWAYS 401).
 * Merges recent audit logs, floor calls, and dealer rotations for a single table
 * into a sanitized, PII/secret-free descending timeline.
 */
// Auth: STAFF
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { UUID_RE } from '../../../../src/lib/commander/memberQrLookup';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tables/[id]/audit-drawer');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;

function titleWords(raw) {
  return String(raw || '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : ''))
    .join(' ');
}

/**
 * Strip emails, phone numbers, PINs, bearer/secret tokens, and control chars
 * so the table audit drawer NEVER exposes PII or credentials.
 */
function scrubSensitiveText(value, maxLen = 200) {
  if (value === null || value === undefined) return '';
  let text = String(value).replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  // Redact email addresses
  text = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted]');
  // Redact explicit pin / secret / token / password assignments
  text = text.replace(
    /\b(pin(?:_code|_hash)?|password|secret|token|sig|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi,
    '$1=[redacted]'
  );
  // Redact Bearer tokens, Commander pairing codes, 2-part Commander device/staff tokens, and 3-part JWTs
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  text = text.replace(/\bpair1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted]');
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{8,})?\b/g, '[redacted]');
  // Redact phone-like digit sequences (10-15 digits with optional separators/country code)
  text = text.replace(/(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g, '[redacted]');
  return text.slice(0, maxLen).trim();
}

function toTimestampMs(value) {
  if (!value) return -Infinity;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : -Infinity;
}

function summarizeAuditRow(row) {
  const actionLabel = titleWords(row.action || 'audit_event');
  const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const parts = [actionLabel];

  const targetName = scrubSensitiveText(row.target_name || '', 60);
  if (targetName) parts.push(targetName);

  if (Array.isArray(meta.verified_ids) || Array.isArray(meta.absent_ids)) {
    const vCount = Array.isArray(meta.verified_ids) ? meta.verified_ids.length : 0;
    const aCount = Array.isArray(meta.absent_ids) ? meta.absent_ids.length : 0;
    parts.push(`${vCount} Verified, ${aCount} Absent`);
  } else if (meta.seat_number != null && Number.isFinite(Number(meta.seat_number))) {
    parts.push(`Seat ${Number(meta.seat_number)}`);
  }

  return scrubSensitiveText(parts.join(' · '), 200);
}

function summarizeFloorCall(row) {
  const reasonLabel = titleWords(row.reason || 'floor_call');
  const desc = scrubSensitiveText(row.description || '', 100);
  const resText = scrubSensitiveText(row.resolution || '', 80);
  const parts = [`Floor Call: ${reasonLabel}`];
  if (desc) parts.push(desc);
  if (resText) parts.push(`Resolution: ${resText}`);
  return scrubSensitiveText(parts.join(' · '), 200);
}

function summarizeDealerRotation(row) {
  const dealerName = scrubSensitiveText(row.dealer_name || 'Dealer', 60) || 'Dealer';
  const hands = Number(row.hands_dealt || 0);
  const statusLabel = row.ended_at ? 'Completed' : 'On Table';
  const handsSuffix = hands > 0 ? ` · ${hands} Hands` : '';
  return scrubSensitiveText(`Dealer Rotation: ${dealerName} (${statusLabel})${handsSuffix}`, 200);
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    // STRICTLY STAFF ONLY (including 15-minute override PIN x-staff-session).
    // Never accept paired device credentials here.
    const staff = await guardStaff(req, res);
    if (!staff) return;

    const rawId = String(req.query?.id ?? '').trim();
    if (!rawId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Table ID Or Table Number Is Required' },
      });
    }

    const rawLimit = req.query?.limit !== undefined ? Number(req.query.limit) : DEFAULT_LIMIT;
    const limit =
      Number.isInteger(rawLimit) && rawLimit >= 1
        ? Math.min(rawLimit, MAX_LIMIT)
        : DEFAULT_LIMIT;

    const supabase = getSupabase();
    let tableQuery = supabase
      .from('commander_tables')
      .select('id, venue_id, table_number, table_name');

    if (UUID_RE.test(rawId)) {
      tableQuery = tableQuery.eq('id', rawId);
    } else if (/^\d+$/.test(rawId) && Number(rawId) >= 1 && Number(rawId) <= 9999) {
      tableQuery = tableQuery
        .eq('venue_id', staff.venue_id)
        .eq('table_number', Number(rawId));
    } else {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Valid Table UUID Or Positive Integer Table Number Required',
        },
      });
    }

    const { data: table, error: tableErr } = await tableQuery.maybeSingle();
    if (tableErr) {
      console.error('[tables/audit-drawer] table lookup error:', tableErr.message || tableErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Table' },
      });
    }

    if (!table) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Table Not Found' },
      });
    }

    if (denyCrossVenue(res, staff, table, 'Table Audit Drawer')) return;

    const venueId = table.venue_id;
    const tableNum = Number(table.table_number);
    const tableIdStr = String(table.id);
    const tableNumStr = String(tableNum);

    const [auditsRes, floorCallsRes, rotationsRes] = await Promise.all([
      supabase
        .from('commander_audit_logs')
        .select(
          'id, action, action_category, actor_type, actor_name, target_type, target_id, target_name, changes, metadata, status, created_at'
        )
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .limit(100),
      supabase
        .from('commander_floor_calls')
        .select('id, reason, description, status, priority, called_by, resolution, created_at')
        .eq('venue_id', venueId)
        .eq('table_number', tableNum)
        .order('created_at', { ascending: false })
        .limit(20),
      supabase
        .from('commander_dealer_rotations')
        .select('id, dealer_name, table_id, table_number, started_at, ended_at, hands_dealt')
        .eq('venue_id', venueId)
        .eq('table_number', tableNum)
        .order('started_at', { ascending: false })
        .limit(20),
    ]);

    if (auditsRes.error && floorCallsRes.error && rotationsRes.error) {
      console.error('[tables/audit-drawer] all source queries failed:', {
        audits: auditsRes.error.message,
        floorCalls: floorCallsRes.error.message,
        rotations: rotationsRes.error.message,
      });
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Table Audit Activity' },
      });
    }

    const unavailable = [];
    if (auditsRes.error) {
      console.warn('[tables/audit-drawer] audit query error:', auditsRes.error.message || auditsRes.error);
      unavailable.push('audit_logs');
    }
    if (floorCallsRes.error) {
      console.warn('[tables/audit-drawer] floor calls query error:', floorCallsRes.error.message || floorCallsRes.error);
      unavailable.push('floor_calls');
    }
    if (rotationsRes.error) {
      console.warn('[tables/audit-drawer] rotations query error:', rotationsRes.error.message || rotationsRes.error);
      unavailable.push('dealer_rotations');
    }

    const matchingAudits = (auditsRes.data || []).filter((row) => {
      if (!row) return false;
      if (row.target_id != null && String(row.target_id) === tableIdStr) return true;
      const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
      const chg = row.changes && typeof row.changes === 'object' ? row.changes : {};
      if (meta.table_number != null && String(meta.table_number) === tableNumStr) return true;
      if (meta.from_table != null && String(meta.from_table) === tableNumStr) return true;
      if (meta.to_table != null && String(meta.to_table) === tableNumStr) return true;
      if (meta.table_id != null && String(meta.table_id) === tableIdStr) return true;
      if (chg.table_number != null && String(chg.table_number) === tableNumStr) return true;
      return false;
    });

    const unified = [];

    for (const row of matchingAudits) {
      const actorFallback =
        row.actor_type === 'staff'
          ? 'Staff'
          : row.actor_type === 'api' || row.metadata?.access === 'device'
            ? 'Table Tablet'
            : 'System';
      unified.push({
        id: `audit:${row.id}`,
        kind: 'audit',
        action: scrubSensitiveText(row.action || 'audit_event', 80) || 'audit_event',
        summary: summarizeAuditRow(row),
        actor_name: scrubSensitiveText(row.actor_name || actorFallback, 80) || actorFallback,
        created_at: row.created_at || null,
        status: scrubSensitiveText(row.status || 'success', 40) || 'success',
      });
    }

    for (const row of floorCallsRes.data || []) {
      unified.push({
        id: `floor_call:${row.id}`,
        kind: 'floor_call',
        action: scrubSensitiveText(row.reason || 'floor_call', 80) || 'floor_call',
        summary: summarizeFloorCall(row),
        actor_name: scrubSensitiveText(row.called_by || 'Table', 80) || 'Table',
        created_at: row.created_at || null,
        status: scrubSensitiveText(row.status || 'pending', 40) || 'pending',
      });
    }

    for (const row of rotationsRes.data || []) {
      const dealerName = scrubSensitiveText(row.dealer_name || 'Dealer', 80) || 'Dealer';
      unified.push({
        id: `dealer_rotation:${row.id}`,
        kind: 'dealer_rotation',
        action: row.ended_at ? 'dealer_rotation_ended' : 'dealer_rotation_started',
        summary: summarizeDealerRotation(row),
        actor_name: dealerName,
        created_at: row.started_at || row.ended_at || null,
        status: row.ended_at ? 'completed' : 'active',
      });
    }

    unified.sort((a, b) => toTimestampMs(b.created_at) - toTimestampMs(a.created_at));
    const events = unified.slice(0, limit);

    return res.status(200).json({
      success: true,
      data: {
        table: {
          id: table.id,
          table_number: tableNum,
          table_name: table.table_name || `Table ${tableNum}`,
        },
        events,
        total_matched: unified.length,
        limit,
        ...(unavailable.length > 0 ? { unavailable } : {}),
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error /tables/[id]/audit-drawer]', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
