/**
 * Incidents API
 * GET  /api/commander/incidents - List incidents (enriched with reported_by_name, resolved_by_name, table_number, witnesses)
 * POST /api/commander/incidents - Create incident (dispute, violation, safety, etc.)
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyUnlessRole, INCIDENT_ROLES } from '../../src/lib/commander/roleGuard';
import { recordStaffAction } from '../../src/lib/commander/staffAudit';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('incidents');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABLE_PREFIX_RE = /^\[Table\s+([^\]]+)\]\s*/i;
const WITNESSES_TAG_RE = /\n?\[Witnesses:\s*([^\]]+)\]\s*$/i;
const CSV_FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;

export function escapeCsvCell(val) {
  if (val === null || val === undefined) return '';
  const raw = String(val);
  const safe = CSV_FORMULA_PREFIX_RE.test(raw) ? `'${raw}` : raw;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r') || safe !== raw) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
export const VALID_INCIDENT_TYPES = [
  'dispute',
  'rules_violation',
  'violation',
  'behavior',
  'safety',
  'security',
  'theft',
  'medical',
  'equipment',
  'collusion',
  'cheating',
  'other',
];
export const VALID_SEVERITIES = ['low', 'medium', 'high', 'critical'];

export function parseIncidentMeta(row, staffMap = {}, tableMap = {}) {
  const rawDesc = String(row.description || '');
  let cleanDesc = rawDesc;
  let parsedTableNumber = null;
  let parsedWitnesses = '';

  const tblMatch = TABLE_PREFIX_RE.exec(cleanDesc);
  if (tblMatch) {
    parsedTableNumber = tblMatch[1].trim();
    cleanDesc = cleanDesc.replace(TABLE_PREFIX_RE, '');
  }

  const witMatch = WITNESSES_TAG_RE.exec(cleanDesc);
  if (witMatch) {
    parsedWitnesses = witMatch[1].trim();
    cleanDesc = cleanDesc.replace(WITNESSES_TAG_RE, '').trim();
  }

  const linkedTable = row.table_id ? tableMap[String(row.table_id)] : null;
  const tableNumber = linkedTable?.table_number != null
    ? String(linkedTable.table_number)
    : parsedTableNumber;

  const reporter = row.reported_by ? staffMap[String(row.reported_by)] : null;
  const resolver = row.resolved_by ? staffMap[String(row.resolved_by)] : null;

  return {
    ...row,
    description: cleanDesc || rawDesc,
    table_number: tableNumber || null,
    table_name: linkedTable?.table_name || null,
    witnesses: parsedWitnesses || null,
    reported_by_name: reporter?.display_name || reporter?.name || row.reported_by_name || 'Floor Staff',
    resolved_by_name: resolver?.display_name || resolver?.name || row.resolved_by_name || null,
    resolved: row.incident_status === 'resolved',
    resolution: row.resolution_notes || null,
    follow_up_required: Boolean(row.follow_up_required),
    players_involved: Array.isArray(row.players_involved) ? row.players_involved.filter(Boolean) : [],
  };
}

export async function enrichIncidents(supabase, venueId, rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) return [];

  const staffIds = [...new Set(
    list
      .flatMap((r) => [r.reported_by, r.resolved_by])
      .filter((id) => typeof id === 'string' && UUID_RE.test(id))
  )];

  const tableIds = [...new Set(
    list
      .map((r) => r.table_id)
      .filter((id) => id !== null && id !== undefined && String(id).trim() !== '')
  )];

  const staffMap = {};
  if (staffIds.length > 0) {
    try {
      const { data: staffRows, error: staffErr } = await supabase
        .from('commander_staff')
        .select('id, user_id, linked_user_id, display_name, role')
        .eq('venue_id', venueId)
        .limit(200);
      if (staffErr) {
        console.warn('[Incidents] Staff enrichment error:', staffErr.message || staffErr);
      }
      for (const s of (staffRows || [])) {
        if (s.id) staffMap[String(s.id)] = s;
        if (s.user_id) staffMap[String(s.user_id)] = s;
        if (s.linked_user_id) staffMap[String(s.linked_user_id)] = s;
      }
    } catch (err) {
      console.warn('[Incidents] Staff enrichment warning:', err?.message || err);
    }
  }

  const tableMap = {};
  if (tableIds.length > 0) {
    try {
      const { data: tableRows, error: tableRowsErr } = await supabase
        .from('commander_tables')
        .select('id, table_number, table_name')
        .eq('venue_id', venueId)
        .in('id', tableIds)
        .limit(200);
      if (tableRowsErr) {
        console.error('[Incidents] Table enrichment error:', tableRowsErr.message || tableRowsErr);
      }
      for (const t of (tableRows || [])) {
        tableMap[String(t.id)] = t;
      }
    } catch (err) {
      console.warn('[Incidents] Table enrichment warning:', err?.message || err);
    }
  }

  return list.map((row) => parseIncidentMeta(row, staffMap, tableMap));
}

// Auth: STAFF - verified staff session (PIN terminal or owner login)
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      // 2026-12-10 (CMD-J): reads had no rate limit.
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;
    // H-14: Both reading and filing Incident Reports require INCIDENT_ROLES (floor, security, manager, owner, admin, dualrate)
    if (denyUnlessRole(res, staff, INCIDENT_ROLES, 'Incident Reports')) return;

    const supabase = getSupabase();

    try {
      if (req.method === 'GET') {
        const { venue_id, status = 'all', limit: rawLimit = '100', format } = req.query;
        if (venue_id !== undefined && venue_id !== '') {
          if (denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;
        }

        const limit = Math.min(parseInt(rawLimit, 10) || 100, 500);
        let query = supabase
          .from('commander_incidents')
          .select('*')
          .eq('venue_id', staff.venue_id)
          .order('created_at', { ascending: false })
          .limit(limit);

        if (status !== 'all') query = query.eq('incident_status', status);

        const { data, error } = await query;
        if (error) {
          console.warn('[Incidents] Query error:', error.message);
          return res.status(500).json({ success: false, error: 'Failed To Fetch Incidents' });
        }

        const incidents = await enrichIncidents(supabase, staff.venue_id, data || []);
        if (String(format || '').toLowerCase() === 'csv') {
          const csvHeader = [
            'ID', 'Created At', 'Type', 'Severity', 'Status', 'Table',
            'Reported By', 'Players Involved', 'Description', 'Action Taken', 'Witnesses',
          ];
          const csvLines = [
            csvHeader.map(escapeCsvCell).join(','),
            ...incidents.map((inc) => [
              inc.id || '',
              inc.created_at || '',
              inc.incident_type || '',
              inc.severity || '',
              inc.incident_status || '',
              inc.table_number || '',
              inc.reported_by_name || '',
              Array.isArray(inc.players_involved) ? inc.players_involved.join('; ') : '',
              inc.description || '',
              inc.action_taken || '',
              inc.witnesses || '',
            ].map(escapeCsvCell).join(',')),
          ];
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Content-Disposition', `attachment; filename="incidents_${staff.venue_id}.csv"`);
          return res.status(200).send(csvLines.join('\n'));
        }
        return res.status(200).json({ success: true, data: { incidents } });
      }

      if (req.method === 'POST') {
        const {
          incident_type,
          severity = 'medium',
          players_involved,
          player_id,
          table_id,
          table_number,
          action_taken,
          witnesses,
          follow_up_required = false,
          description,
        } = req.body || {};

        const trimmedDesc = String(description || '').trim();
        if (!trimmedDesc) {
          return res.status(400).json({ success: false, error: 'Description Is Required' });
        }
        // 2026-12-10 (CMD-J): description, action taken and the players list
        // were stored at any size.
        if (trimmedDesc.length > 4000
            || (action_taken !== undefined && action_taken !== null && String(action_taken).length > 2000)
            || (Array.isArray(players_involved) && (players_involved.length > 20
              || players_involved.some((p) => String(p || '').length > 120)))) {
          return res.status(400).json({ success: false, error: 'Description, Action Taken Or Players List Is Too Long' });
        }

        const normalizedType = String(incident_type || 'other').trim().toLowerCase();
        if (!VALID_INCIDENT_TYPES.includes(normalizedType)) {
          return res.status(400).json({ success: false, error: 'Invalid Incident Type' });
        }

        const normalizedSeverity = String(severity || 'medium').trim().toLowerCase();
        if (!VALID_SEVERITIES.includes(normalizedSeverity)) {
          return res.status(400).json({ success: false, error: 'Invalid Severity Level' });
        }

        // Resolve & verify table_id belongs to staff.venue_id
        let resolvedTableId = table_id || null;
        let resolvedTableNumber = table_number != null && String(table_number).trim() !== ''
          ? String(table_number).trim()
          : null;

        if (resolvedTableId) {
          const { data: tableRow, error: tableErr } = await supabase
            .from('commander_tables')
            .select('id, venue_id')
            .eq('id', resolvedTableId)
            .maybeSingle();
          if (tableErr) {
            console.warn('[Incidents] Table verification error:', tableErr.message || tableErr);
            return res.status(500).json({ success: false, error: 'Failed To Verify Table' });
          }
          if (!tableRow) {
            return res.status(400).json({ success: false, error: 'Table Not Found' });
          }
          if (denyCrossVenue(res, staff, tableRow, 'Table')) return;
        } else if (resolvedTableNumber) {
          const parsedNum = parseInt(resolvedTableNumber, 10);
          if (Number.isInteger(parsedNum)) {
            const { data: matchedTable, error: matchErr } = await supabase
              .from('commander_tables')
              .select('id, table_number')
              .eq('venue_id', staff.venue_id)
              .eq('table_number', parsedNum)
              .maybeSingle();
            if (matchErr) {
              console.error('[Incidents] Table number lookup error:', matchErr.message || matchErr);
            } else if (matchedTable?.id) {
              resolvedTableId = matchedTable.id;
            }
          }
        }

        let storedDescription = trimmedDesc;
        if (resolvedTableNumber && !resolvedTableId) {
          storedDescription = `[Table ${resolvedTableNumber.slice(0, 20)}] ${storedDescription}`;
        }
        const trimmedWitnesses = String(witnesses || '').trim();
        if (trimmedWitnesses) {
          storedDescription = `${storedDescription}\n[Witnesses: ${trimmedWitnesses.slice(0, 300)}]`;
        }

        const cleanedPlayers = Array.isArray(players_involved)
          ? players_involved.map((p) => String(p || '').trim()).filter(Boolean)
          : [];

        const insertPayload = {
          venue_id: staff.venue_id,
          incident_type: normalizedType,
          severity: normalizedSeverity,
          players_involved: cleanedPlayers,
          description: storedDescription,
          incident_status: 'open',
          reported_by: staff.id,
          follow_up_required: Boolean(follow_up_required),
          created_at: new Date().toISOString(),
        };
        if (resolvedTableId) insertPayload.table_id = resolvedTableId;
        if (player_id) insertPayload.player_id = player_id;
        if (action_taken && String(action_taken).trim()) {
          insertPayload.action_taken = String(action_taken).trim();
        }

        const { data, error } = await supabase
          .from('commander_incidents')
          .insert(insertPayload)
          .select()
          .maybeSingle();

        if (error) {
          console.warn('Incident create error:', error);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
        }

        const [enriched] = await enrichIncidents(supabase, staff.venue_id, data ? [data] : []);
        await recordStaffAction({
          staff,
          req,
          category: 'incident',
          action: 'create',
          targetType: 'commander_incidents',
          targetId: data?.id,
          targetName: `${normalizedType} Incident`,
          changes: { incident_type: normalizedType, severity: normalizedSeverity },
          message: `Incident Filed: ${normalizedType.replace(/_/g, ' ')} (${normalizedSeverity})`,
          detail: storedDescription.slice(0, 200),
          tableNumber: resolvedTableNumber,
        });
        return res.status(201).json({ success: true, data: { incident: enriched || data } });
      }

      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    } catch (err) {
      console.warn('Incidents error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
