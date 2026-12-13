/**
 * Silent Floor-To-Table Directives API (Wave 3)
 * GET   /api/commander/floor/directives[?table_number=N]
 * POST  /api/commander/floor/directives   - Floor staff sends a directive to specific tables or 'all'
 * PATCH /api/commander/floor/directives   - Table/staff acknowledges (`acknowledge`) or staff dismisses (`dismiss`)
 *
 * Persists durably inside `commander_venue_settings.desk_customization.floor_directives`
 * via optimistic CAS (`patchDeskKeyIfUnchanged`), auto-expiring directives past
 * `expires_at` (default 60 min) and bounding stored history to 50 entries.
 *
 * Auth:
 *  - GET: staff session OR paired table device token (device strictly bound to its own venue + table / 'all')
 *  - POST: verified staff session + enforceVenueFloorPermission(..., 'claim_urgent_calls') + audit `floor_directive_sent`
 *  - PATCH acknowledge: staff session OR paired table device token (device strictly bound to its own venue + table; 403 on mismatch)
 *  - PATCH dismiss: verified staff session + enforceVenueFloorPermission(..., 'claim_urgent_calls')
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { resolveFloorCaller } from '../../../src/lib/commander/deviceCredential';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DESK_VERSION_COLUMNS,
  DESK_CONFLICT_BODY,
  patchDeskKeyIfUnchanged,
} from '../../../src/lib/commander/deskCustomizationWrite';
import { broadcastTableSync } from '../../../src/lib/commander/tableTabletAuth';

export const MAX_STORED_DIRECTIVES = 50;
export const DEFAULT_TTL_MINUTES = 60;
export const MIN_TTL_MINUTES = 5;
export const MAX_TTL_MINUTES = 240;
export const MAX_DIRECTIVE_MESSAGE_LEN = 200;
export const VALID_DIRECTIVE_PRIORITIES = Object.freeze(['normal', 'urgent']);

export const DIRECTIVE_PRESETS = Object.freeze([
  { key: 'hold_seat_cage', label: 'Hold Seat - Player At Cage', priority: 'normal' },
  { key: 'last_three_hands', label: 'Last 3 Hands Before Table Break', priority: 'urgent' },
  { key: 'color_up_green', label: 'Color Up Green Chips', priority: 'normal' },
  { key: 'rake_drop_change', label: 'Rake Drop Change', priority: 'normal' },
]);

const CAS_MAX_ATTEMPTS = 3;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/directives');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function parseTableNumber(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 500 ? n : NaN;
}

function parseTargetTables(raw) {
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'all') {
    return { ok: true, value: 'all' };
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200) {
    return { ok: false, error: 'Target Tables Must Be All Or A Non-Empty List Of Table Numbers' };
  }
  const unique = new Set();
  for (const item of raw) {
    const n = parseTableNumber(item);
    if (n === null || Number.isNaN(n)) {
      return { ok: false, error: 'Every Target Table Must Be A Valid Table Number' };
    }
    unique.add(n);
  }
  return { ok: true, value: [...unique].sort((a, b) => a - b) };
}

/**
 * Pure helper: does a directive target a given table number?
 */
export function directiveTargetsTable(directive, tableNumber) {
  const n = Number(tableNumber);
  if (!directive || typeof directive !== 'object' || !Number.isInteger(n) || n < 1) return false;
  if (directive.target_tables === 'all') return true;
  if (Array.isArray(directive.target_tables)) {
    return directive.target_tables.some((t) => Number(t) === n);
  }
  return false;
}

/**
 * Pure helper: auto-expire directives past `expires_at`, separate active vs recent,
 * and bound total entries to MAX_STORED_DIRECTIVES (50).
 */
export function compactDirectives(rawList = [], nowMs = Date.now()) {
  const list = Array.isArray(rawList)
    ? rawList.filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && item.id)
    : [];

  const active = [];
  const recent = [];

  for (const raw of list) {
    const acks = raw.acks && typeof raw.acks === 'object' && !Array.isArray(raw.acks)
      ? raw.acks
      : {};
    const expiresMs = raw.expires_at ? Date.parse(String(raw.expires_at)) : NaN;
    const isDismissed = raw.status === 'dismissed' || Boolean(raw.dismissed_at);
    const isExpired = !isDismissed && Number.isFinite(expiresMs) && expiresMs <= nowMs;
    const status = isDismissed ? 'dismissed' : isExpired ? 'expired' : 'active';
    const normalized = { ...raw, status, acks };

    if (status === 'active') active.push(normalized);
    else recent.push(normalized);
  }

  active.sort((a, b) => {
    const pa = a.priority === 'urgent' ? 0 : 1;
    const pb = b.priority === 'urgent' ? 0 : 1;
    if (pa !== pb) return pa - pb;
    const ta = Date.parse(a.created_at || '') || 0;
    const tb = Date.parse(b.created_at || '') || 0;
    return tb - ta;
  });

  recent.sort((a, b) => {
    const ta = Date.parse(a.dismissed_at || a.updated_at || a.expires_at || a.created_at || '') || 0;
    const tb = Date.parse(b.dismissed_at || b.updated_at || b.expires_at || b.created_at || '') || 0;
    return tb - ta;
  });

  const boundedActive = active.slice(0, MAX_STORED_DIRECTIVES);
  const remainingSlots = Math.max(0, MAX_STORED_DIRECTIVES - boundedActive.length);
  const boundedRecent = recent.slice(0, remainingSlots);
  const compacted = [...boundedActive, ...boundedRecent];

  return { active: boundedActive, recent: boundedRecent, compacted };
}

/**
 * Pure helper: extract active directives targeting a specific table
 * (excluding directives already acknowledged by that table unless `includeAcknowledged` is true).
 */
export function filterActiveDirectivesForTable(
  rawList = [],
  tableNumber,
  { includeAcknowledged = false, nowMs = Date.now() } = {}
) {
  const n = Number(tableNumber);
  if (!Number.isInteger(n) || n < 1) return [];
  const { active } = compactDirectives(rawList, nowMs);
  return active.filter((dir) => {
    if (!directiveTargetsTable(dir, n)) return false;
    if (!includeAcknowledged && dir.acks && dir.acks[String(n)]) return false;
    return true;
  });
}

function extractDirectivesList(deskCustomization) {
  const desk = deskCustomization && typeof deskCustomization === 'object' ? deskCustomization : {};
  return Array.isArray(desk.floor_directives) ? desk.floor_directives : [];
}

function scopeDirectiveForDevice(directive, tableNumber) {
  const key = String(tableNumber);
  const ownAck = directive.acks && directive.acks[key] ? { [key]: directive.acks[key] } : {};
  return {
    id: directive.id,
    target_tables: directive.target_tables,
    message: directive.message,
    priority: directive.priority,
    preset_key: directive.preset_key || null,
    status: directive.status,
    acks: ownAck,
    created_at: directive.created_at,
    expires_at: directive.expires_at,
    sent_by_name: directive.sent_by_name || 'Floor Staff',
  };
}

async function auditDirective(action, staff, directive, metadata, req) {
  try {
    const targetDesc = directive.target_tables === 'all'
      ? 'All Active Tables'
      : `Tables ${Array.isArray(directive.target_tables) ? directive.target_tables.join(', ') : ''}`;
    await logAction(
      { action, category: 'table' },
      {
        venueId: staff.venue_id,
        staffId: staff.id,
        targetType: 'floor_directive',
        targetId: String(directive.id),
        targetName: targetDesc,
        metadata: {
          directive_id: directive.id,
          target_tables: directive.target_tables,
          priority: directive.priority,
          preset_key: directive.preset_key || null,
          ...metadata,
        },
        req,
      }
    );
  } catch (err) {
    console.warn('[floor/directives] audit warning:', err?.message || err);
  }
}

async function readSettingsRow(supabase, venueId) {
  return supabase
    .from('commander_venue_settings')
    .select(DESK_VERSION_COLUMNS)
    .eq('venue_id', venueId)
    .maybeSingle();
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!['GET', 'POST', 'PATCH'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'PATCH']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const supabase = getSupabase();
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    // ── GET: Staff session OR paired table device token ──
    if (req.method === 'GET') {
      const caller = await resolveFloorCaller(req, supabase);
      if (caller.kind === 'error') {
        const isRevoked = caller.error?.code === 'DEVICE_CREDENTIAL_REVOKED';
        return res.status(caller.error.status).json({
          success: false,
          ...(isRevoked ? { code: 'device_revoked', revoked: true } : {}),
          error: caller.error,
        });
      }
      if (caller.kind === 'none') {
        return res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Authentication Required' },
        });
      }

      const rawQueryVenue = req.query?.venue_id;
      const rawQueryTable = req.query?.table_number ?? req.query?.table;
      const requestedTable = parseTableNumber(rawQueryTable);
      if (Number.isNaN(requestedTable)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required' },
        });
      }

      let venueId;
      let filterTable = requestedTable;

      if (caller.kind === 'device') {
        if (caller.device.kind !== 'tablet' || !Number.isInteger(caller.device.table_number)) {
          return res.status(403).json({
            success: false,
            error: { code: 'FORBIDDEN', message: 'Table Tablet Credential Required' },
          });
        }
        if (rawQueryVenue !== undefined && rawQueryVenue !== null && rawQueryVenue !== ''
            && String(rawQueryVenue) !== String(caller.venue_id)) {
          return res.status(403).json({
            success: false,
            error: { code: 'WRONG_VENUE', message: 'Directives Belong To A Different Venue' },
          });
        }
        if (requestedTable !== null && requestedTable !== caller.device.table_number) {
          return res.status(403).json({
            success: false,
            error: { code: 'WRONG_TABLE', message: 'This Tablet Can Only Read Its Own Table Directives' },
          });
        }
        venueId = Number(caller.venue_id);
        filterTable = caller.device.table_number;
      } else {
        const staff = caller.staff;
        if (rawQueryVenue !== undefined && rawQueryVenue !== null && rawQueryVenue !== '') {
          if (denyCrossVenue(res, staff, { venue_id: rawQueryVenue }, 'Floor Directives')) return;
        }
        venueId = Number(staff.venue_id);
      }

      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
        });
      }

      const { data: settingsRow, error: settingsErr } = await readSettingsRow(supabase, venueId);
      if (settingsErr) {
        console.error('[floor/directives] settings read error:', settingsErr.message || settingsErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Floor Directives' },
        });
      }

      const { active, recent } = compactDirectives(extractDirectivesList(settingsRow?.desk_customization), nowMs);
      let filteredActive = filterTable !== null
        ? active.filter((d) => directiveTargetsTable(d, filterTable))
        : active;
      let filteredRecent = filterTable !== null
        ? recent.filter((d) => directiveTargetsTable(d, filterTable))
        : recent;

      if (caller.kind === 'device') {
        filteredActive = filteredActive.map((d) => scopeDirectiveForDevice(d, filterTable));
        filteredRecent = filteredRecent.map((d) => scopeDirectiveForDevice(d, filterTable));
      }

      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          active: filteredActive,
          recent: filteredRecent,
          presets: DIRECTIVE_PRESETS,
        },
      });
    }

    // ── POST: Staff sends a directive ──
    if (req.method === 'POST') {
      const staff = await guardStaff(req, res);
      if (!staff) return;

      const rawVenueId = body.venue_id ?? req.query?.venue_id ?? staff.venue_id;
      const venueId = Number(rawVenueId);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Floor Directives')) return;

      const targetParsed = parseTargetTables(body.target_tables);
      if (!targetParsed.ok) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: targetParsed.error },
        });
      }

      if (typeof body.message !== 'string') {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Directive Message Must Be Text',
          },
        });
      }
      const message = body.message.replace(/\s+/g, ' ').trim();
      if (message.length < 1 || message.length > MAX_DIRECTIVE_MESSAGE_LEN) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `Directive Message Must Be Between 1 And ${MAX_DIRECTIVE_MESSAGE_LEN} Characters`,
          },
        });
      }

      const priority = body.priority === undefined || body.priority === null || body.priority === ''
        ? 'normal'
        : String(body.priority).trim().toLowerCase();
      if (!VALID_DIRECTIVE_PRIORITIES.includes(priority)) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Priority Must Be Normal Or Urgent' },
        });
      }

      let ttlMinutes = DEFAULT_TTL_MINUTES;
      if (body.ttl_minutes !== undefined && body.ttl_minutes !== null && body.ttl_minutes !== '') {
        const parsedTtl = Number(body.ttl_minutes);
        if (!Number.isFinite(parsedTtl) || parsedTtl < MIN_TTL_MINUTES || parsedTtl > MAX_TTL_MINUTES) {
          return res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: `TTL Minutes Must Be Between ${MIN_TTL_MINUTES} And ${MAX_TTL_MINUTES}`,
            },
          });
        }
        ttlMinutes = Math.round(parsedTtl);
      }

      const presetKey = typeof body.preset_key === 'string' && body.preset_key.trim()
        ? body.preset_key.trim().slice(0, 64)
        : null;

      const updatedBy = staff.linked_user_id || staff.user_id || null;
      const sentByName = String(staff.display_name || staff.name || staff.role || 'Floor Staff').trim().slice(0, 80);

      let createdDirective = null;
      let finalActive = [];
      let finalRecent = [];
      let permChecked = false;

      for (let attempt = 0; attempt < CAS_MAX_ATTEMPTS; attempt += 1) {
        const { data: settingsRow, error: settingsErr } = await readSettingsRow(supabase, venueId);
        if (settingsErr) {
          console.error('[floor/directives] POST settings read error:', settingsErr.message || settingsErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Load Floor Directives' },
          });
        }

        if (!permChecked) {
          const allowed = await enforceVenueFloorPermission(
            supabase,
            res,
            staff,
            'claim_urgent_calls',
            'Sending Floor Directives',
            settingsRow?.desk_customization || null
          );
          if (!allowed) return;
          permChecked = true;
        }

        const existing = extractDirectivesList(settingsRow?.desk_customization);
        const directive = {
          id: crypto.randomUUID(),
          venue_id: venueId,
          target_tables: targetParsed.value,
          message,
          priority,
          preset_key: presetKey,
          status: 'active',
          acks: {},
          created_at: nowIso,
          updated_at: nowIso,
          expires_at: new Date(nowMs + ttlMinutes * 60 * 1000).toISOString(),
          sent_by_staff_id: staff.id || null,
          sent_by_name: sentByName,
        };

        const { active, recent, compacted } = compactDirectives([directive, ...existing], nowMs);
        const saved = await patchDeskKeyIfUnchanged(supabase, {
          venueId,
          readRow: settingsRow || null,
          path: ['floor_directives'],
          value: compacted,
          updatedBy,
        });

        if (saved.conflict) continue;
        if (saved.error) {
          console.error('[floor/directives] POST save error:', saved.error.message || saved.error);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Save Floor Directive' },
          });
        }

        createdDirective = directive;
        finalActive = active;
        finalRecent = recent;
        break;
      }

      if (!createdDirective) {
        return res.status(409).json(DESK_CONFLICT_BODY);
      }

      await auditDirective('floor_directive_sent', staff, createdDirective, {
        message: createdDirective.message,
        ttl_minutes: ttlMinutes,
      }, req);

      const postTargets = Array.isArray(createdDirective.target_tables) ? createdDirective.target_tables : null;
      broadcastTableSync({
        venueId,
        tableNumber: postTargets && postTargets.length === 1 ? postTargets[0] : null,
        table_numbers: postTargets,
        reason: 'floor_directive_sent',
        event_type: 'floor_directive',
      });

      return res.status(201).json({
        success: true,
        data: {
          directive: createdDirective,
          active: finalActive,
          recent: finalRecent,
          message: 'Floor Directive Sent',
        },
      });
    }

    // ── PATCH: acknowledge (staff OR paired device) | dismiss (staff with permission) ──
    const action = String(body.action || '').trim().toLowerCase();
    const directiveId = String(body.directive_id || body.id || '').trim();

    if (!['acknowledge', 'dismiss'].includes(action)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Action Must Be Acknowledge Or Dismiss' },
      });
    }
    if (!directiveId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Directive ID Is Required' },
      });
    }

    if (action === 'dismiss') {
      const staff = await guardStaff(req, res);
      if (!staff) return;

      const rawVenueId = body.venue_id ?? req.query?.venue_id ?? staff.venue_id;
      const venueId = Number(rawVenueId);
      if (!Number.isInteger(venueId) || venueId <= 0) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
        });
      }
      if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Floor Directives')) return;

      const updatedBy = staff.linked_user_id || staff.user_id || null;
      const staffName = String(staff.display_name || staff.name || staff.role || 'Floor Staff').trim().slice(0, 80);

      let dismissedDirective = null;
      let finalActive = [];
      let finalRecent = [];
      let permChecked = false;

      for (let attempt = 0; attempt < CAS_MAX_ATTEMPTS; attempt += 1) {
        const { data: settingsRow, error: settingsErr } = await readSettingsRow(supabase, venueId);
        if (settingsErr) {
          console.error('[floor/directives] dismiss settings read error:', settingsErr.message || settingsErr);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Load Floor Directives' },
          });
        }

        if (!permChecked) {
          const allowed = await enforceVenueFloorPermission(
            supabase,
            res,
            staff,
            'claim_urgent_calls',
            'Dismissing Floor Directives',
            settingsRow?.desk_customization || null
          );
          if (!allowed) return;
          permChecked = true;
        }

        const existing = extractDirectivesList(settingsRow?.desk_customization);
        const idx = existing.findIndex((d) => d && String(d.id) === directiveId);
        if (idx === -1) {
          return res.status(404).json({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Floor Directive Not Found' },
          });
        }

        const updated = {
          ...existing[idx],
          status: 'dismissed',
          dismissed_at: nowIso,
          dismissed_by_staff_id: staff.id || null,
          dismissed_by_name: staffName,
          updated_at: nowIso,
        };
        const nextList = existing.slice();
        nextList[idx] = updated;
        const { active, recent, compacted } = compactDirectives(nextList, nowMs);

        const saved = await patchDeskKeyIfUnchanged(supabase, {
          venueId,
          readRow: settingsRow || null,
          path: ['floor_directives'],
          value: compacted,
          updatedBy,
        });

        if (saved.conflict) continue;
        if (saved.error) {
          console.error('[floor/directives] dismiss save error:', saved.error.message || saved.error);
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Dismiss Floor Directive' },
          });
        }

        dismissedDirective = updated;
        finalActive = active;
        finalRecent = recent;
        break;
      }

      if (!dismissedDirective) {
        return res.status(409).json(DESK_CONFLICT_BODY);
      }

      await auditDirective('floor_directive_dismissed', staff, dismissedDirective, {}, req);

      const dismissTargets = Array.isArray(dismissedDirective.target_tables) ? dismissedDirective.target_tables : null;
      broadcastTableSync({
        venueId,
        tableNumber: dismissTargets && dismissTargets.length === 1 ? dismissTargets[0] : null,
        table_numbers: dismissTargets,
        reason: 'floor_directive_dismissed',
        event_type: 'floor_directive',
      });

      return res.status(200).json({
        success: true,
        data: {
          directive: dismissedDirective,
          active: finalActive,
          recent: finalRecent,
          message: 'Floor Directive Dismissed',
        },
      });
    }

    // ── PATCH acknowledge: staff session OR paired table device token ──
    const caller = await resolveFloorCaller(req, supabase);
    if (caller.kind === 'error') {
      const isRevoked = caller.error?.code === 'DEVICE_CREDENTIAL_REVOKED';
      return res.status(caller.error.status).json({
        success: false,
        ...(isRevoked ? { code: 'device_revoked', revoked: true } : {}),
        error: caller.error,
      });
    }
    if (caller.kind === 'none') {
      return res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Authentication Required' },
      });
    }

    const tableNum = parseTableNumber(body.table_number);
    if (tableNum === null || Number.isNaN(tableNum)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Table Number Is Required To Acknowledge' },
      });
    }

    let venueId;
    let actorName;
    let updatedBy = null;

    if (caller.kind === 'device') {
      if (caller.device.kind !== 'tablet' || !Number.isInteger(caller.device.table_number)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Table Tablet Credential Required' },
        });
      }
      if (body.venue_id !== undefined && body.venue_id !== null && body.venue_id !== ''
          && String(body.venue_id) !== String(caller.venue_id)) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_VENUE', message: 'This Tablet Belongs To A Different Venue' },
        });
      }
      if (tableNum !== caller.device.table_number) {
        return res.status(403).json({
          success: false,
          error: { code: 'WRONG_TABLE', message: 'This Tablet Can Only Acknowledge Its Own Table' },
        });
      }
      venueId = Number(caller.venue_id);
      actorName = `Table ${tableNum} Tablet`;
    } else {
      const staff = caller.staff;
      const rawVenue = body.venue_id ?? req.query?.venue_id ?? staff.venue_id;
      if (rawVenue !== undefined && rawVenue !== null && rawVenue !== '') {
        if (denyCrossVenue(res, staff, { venue_id: rawVenue }, 'Floor Directives')) return;
      }
      venueId = Number(staff.venue_id);
      actorName = String(staff.display_name || staff.name || staff.role || 'Staff').trim().slice(0, 80);
      updatedBy = staff.linked_user_id || staff.user_id || null;
    }

    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    let ackedDirective = null;
    let finalActive = [];
    let finalRecent = [];

    for (let attempt = 0; attempt < CAS_MAX_ATTEMPTS; attempt += 1) {
      const { data: settingsRow, error: settingsErr } = await readSettingsRow(supabase, venueId);
      if (settingsErr) {
        console.error('[floor/directives] acknowledge settings read error:', settingsErr.message || settingsErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Load Floor Directives' },
        });
      }

      const existing = extractDirectivesList(settingsRow?.desk_customization);
      const idx = existing.findIndex((d) => d && String(d.id) === directiveId);
      if (idx === -1) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Floor Directive Not Found' },
        });
      }

      const targetDir = existing[idx];
      const expiresMs = targetDir?.expires_at ? Date.parse(targetDir.expires_at) : NaN;
      if (targetDir?.status !== 'active' || (Number.isFinite(expiresMs) && expiresMs <= nowMs)) {
        return res.status(409).json({
          success: false,
          error: { code: 'CONFLICT', message: 'Floor Directive Is No Longer Active' },
        });
      }
      if (!directiveTargetsTable(targetDir, tableNum)) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Directive Does Not Target This Table' },
        });
      }

      const prevAcks = targetDir.acks && typeof targetDir.acks === 'object' && !Array.isArray(targetDir.acks)
        ? targetDir.acks
        : {};
      const nextAcks = {
        ...prevAcks,
        [String(tableNum)]: {
          table_number: tableNum,
          acknowledged_at: nowIso,
          acknowledged_by: actorName,
          acknowledged_by_type: caller.kind,
        },
      };

      const updated = {
        ...targetDir,
        acks: nextAcks,
        updated_at: nowIso,
      };
      const nextList = existing.slice();
      nextList[idx] = updated;
      const { active, recent, compacted } = compactDirectives(nextList, nowMs);

      const saved = await patchDeskKeyIfUnchanged(supabase, {
        venueId,
        readRow: settingsRow || null,
        path: ['floor_directives'],
        value: compacted,
        updatedBy,
      });

      if (saved.conflict) continue;
      if (saved.error) {
        console.error('[floor/directives] acknowledge save error:', saved.error.message || saved.error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Acknowledge Floor Directive' },
        });
      }

      ackedDirective = caller.kind === 'device' ? scopeDirectiveForDevice(updated, tableNum) : updated;
      finalActive = caller.kind === 'device'
        ? active.filter((d) => directiveTargetsTable(d, tableNum)).map((d) => scopeDirectiveForDevice(d, tableNum))
        : active;
      finalRecent = caller.kind === 'device'
        ? recent.filter((d) => directiveTargetsTable(d, tableNum)).map((d) => scopeDirectiveForDevice(d, tableNum))
        : recent;
      break;
    }

    if (!ackedDirective) {
      return res.status(409).json(DESK_CONFLICT_BODY);
    }

    broadcastTableSync({
      venueId,
      tableNumber: tableNum,
      reason: 'floor_directive_acknowledged',
      event_type: 'floor_directive',
    });

    return res.status(200).json({
      success: true,
      data: {
        directive: ackedDirective,
        active: finalActive,
        recent: finalRecent,
        message: `Directive Acknowledged By Table ${tableNum}`,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[floor/directives] error reporting failed:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[floor/directives] unexpected error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
