/**
 * Floor & Open-Game Presets API
 * GET    /api/commander/floor/presets?kind=open_game|floor_layout|all
 * POST   /api/commander/floor/presets   { kind: 'open_game'|'floor_layout', ... }
 * DELETE /api/commander/floor/presets?kind=open_game|floor_layout&id=<id>
 *
 * Persists BOTH:
 *  - `open_game_presets` (max 20 per venue)
 *  - `floor_layout_templates` (max 12 per venue)
 * inside `commander_venue_settings.desk_customization` via the atomic row-locked
 * `patchDeskKeyIfUnchanged` helper, and derives the top 6 deduplicated recently
 * opened cash games from `commander_games`.
 *
 * Auth: STAFF (`guardStaff` + session venue scoping); writes require `manage_games`.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessPermission } from '../../../src/lib/commander/roleGuard';
import { enforceVenueFloorPermission } from '../../../src/lib/commander/floorPermissions';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  DESK_VERSION_COLUMNS,
  DESK_CONFLICT_BODY,
  patchDeskKeyIfUnchanged,
} from '../../../src/lib/commander/deskCustomizationWrite';

export const MAX_OPEN_GAME_PRESETS = 20;
export const MAX_FLOOR_LAYOUT_TEMPLATES = 12;
export const MAX_RECENT_GAMES = 6;
export const MAX_TEMPLATE_POSITIONS = 200;
export const VALID_PRESET_KINDS = Object.freeze(['open_game', 'floor_layout']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/presets');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function normalizeGameCode(raw) {
  return String(raw || '').trim().toUpperCase().slice(0, 32);
}

function normalizeStakesKey(raw) {
  return String(raw || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
}

function parseOptionalBuyin(raw) {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return { ok: false, value: null };
  return { ok: true, value: Math.round(n) };
}

function normalizeRotation(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return ((Math.round(n) % 360) + 360) % 360;
}

export function normalizeOpenGamePresets(deskCustomization) {
  const raw = deskCustomization && typeof deskCustomization === 'object'
    ? deskCustomization.open_game_presets
    : null;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim())
    .slice(0, MAX_OPEN_GAME_PRESETS)
    .map((item) => {
      const minB = parseOptionalBuyin(item.min_buyin);
      const maxB = parseOptionalBuyin(item.max_buyin);
      const maxP = Number(item.max_players);
      return {
        id: String(item.id).trim(),
        name: String(item.name || 'Saved Game Preset').trim().slice(0, 80),
        game_type: normalizeGameCode(item.game_type || 'NLH') || 'NLH',
        stakes: String(item.stakes || '').trim().slice(0, 40),
        min_buyin: minB.ok ? minB.value : null,
        max_buyin: maxB.ok ? maxB.value : null,
        max_players: Number.isInteger(maxP) && maxP >= 2 && maxP <= 10 ? maxP : 9,
        is_must_move: Boolean(item.is_must_move),
        updated_at: typeof item.updated_at === 'string' ? item.updated_at : '',
      };
    });
}

export function normalizeFloorLayoutTemplates(deskCustomization) {
  const raw = deskCustomization && typeof deskCustomization === 'object'
    ? deskCustomization.floor_layout_templates
    : null;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim())
    .slice(0, MAX_FLOOR_LAYOUT_TEMPLATES)
    .map((item) => ({
      id: String(item.id).trim(),
      name: String(item.name || 'Layout Template').trim().slice(0, 80),
      description: String(item.description || '').trim().slice(0, 240),
      updated_at: typeof item.updated_at === 'string' ? item.updated_at : '',
      positions: Array.isArray(item.positions)
        ? item.positions
          .filter((p) => p && typeof p === 'object' && Number.isFinite(Number(p.position_x)) && Number.isFinite(Number(p.position_y)))
          .slice(0, MAX_TEMPLATE_POSITIONS)
          .map((p) => ({
            table_id: p.table_id ? String(p.table_id).trim() : null,
            table_number: p.table_number !== null && p.table_number !== undefined && Number.isFinite(Number(p.table_number))
              ? Number(p.table_number)
              : null,
            position_x: Math.round(Number(p.position_x)),
            position_y: Math.round(Number(p.position_y)),
            rotation: normalizeRotation(p.rotation),
          }))
        : [],
    }));
}

export function deriveRecentGameConfigs(gamesRows) {
  const seen = new Set();
  const out = [];
  for (const g of Array.isArray(gamesRows) ? gamesRows : []) {
    const gameType = normalizeGameCode(g?.game_type);
    const stakes = String(g?.stakes || '').trim().slice(0, 40);
    if (!gameType || !stakes) continue;
    const key = `${gameType}|${normalizeStakesKey(stakes)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const minB = parseOptionalBuyin(g.min_buyin);
    const maxB = parseOptionalBuyin(g.max_buyin);
    const maxP = Number(g.max_players);
    out.push({
      key,
      game_type: gameType,
      stakes,
      min_buyin: minB.ok ? minB.value : null,
      max_buyin: maxB.ok ? maxB.value : null,
      max_players: Number.isInteger(maxP) && maxP >= 2 && maxP <= 10 ? maxP : 9,
      is_must_move: Boolean(g.is_must_move),
      last_opened_at: g.started_at || g.created_at || null,
    });
    if (out.length >= MAX_RECENT_GAMES) break;
  }
  return out;
}

export function validateOpenGamePresetInput(body) {
  const src = body && typeof body === 'object' ? body : {};
  const name = String(src.name || '').trim();
  const gameType = normalizeGameCode(src.game_type);
  const stakes = String(src.stakes || '').trim();

  if (!name || name.length > 80) {
    return { ok: false, error: 'Preset Name Must Be Between 1 And 80 Characters' };
  }
  if (!gameType || gameType.length > 32) {
    return { ok: false, error: 'Game Type Is Required' };
  }
  if (!stakes || stakes.length > 40) {
    return { ok: false, error: 'Stakes Are Required' };
  }

  const minBuyin = parseOptionalBuyin(src.min_buyin);
  const maxBuyin = parseOptionalBuyin(src.max_buyin);
  if (!minBuyin.ok || !maxBuyin.ok) {
    return { ok: false, error: 'Buy-In Limits Must Be Valid Non-Negative Numbers' };
  }
  if (minBuyin.value !== null && maxBuyin.value !== null && maxBuyin.value < minBuyin.value) {
    return { ok: false, error: 'Max Buy-In Must Be Greater Than Or Equal To Min Buy-In' };
  }

  const rawMaxPlayers = src.max_players === undefined || src.max_players === null || src.max_players === ''
    ? 9
    : Number(src.max_players);
  if (!Number.isInteger(rawMaxPlayers) || rawMaxPlayers < 2 || rawMaxPlayers > 10) {
    return { ok: false, error: 'Max Seats Must Be A Whole Number Between 2 And 10' };
  }

  return {
    ok: true,
    value: {
      id: typeof src.id === 'string' && src.id.trim() ? src.id.trim().slice(0, 80) : null,
      name,
      game_type: gameType,
      stakes,
      min_buyin: minBuyin.value,
      max_buyin: maxBuyin.value,
      max_players: rawMaxPlayers,
      is_must_move: Boolean(src.is_must_move),
    },
  };
}

export function validateFloorLayoutTemplateInput(body) {
  const src = body && typeof body === 'object' ? body : {};
  const name = String(src.name || '').trim();
  const description = String(src.description || '').trim().slice(0, 240);

  if (!name || name.length > 80) {
    return { ok: false, error: 'Template Name Must Be Between 1 And 80 Characters' };
  }
  if (!Array.isArray(src.positions) || src.positions.length === 0) {
    return { ok: false, error: 'Layout Template Must Include At Least One Table Position' };
  }
  if (src.positions.length > MAX_TEMPLATE_POSITIONS) {
    return { ok: false, error: `Layout Template Cannot Exceed ${MAX_TEMPLATE_POSITIONS} Tables` };
  }

  const cleanPositions = [];
  for (const pos of src.positions) {
    if (!pos || typeof pos !== 'object') {
      return { ok: false, error: 'Every Layout Position Must Be A Valid Object' };
    }
    const tableId = typeof pos.table_id === 'string' && pos.table_id.trim() ? pos.table_id.trim().slice(0, 80) : null;
    const rawNum = pos.table_number !== null && pos.table_number !== undefined && pos.table_number !== ''
      ? Number(pos.table_number)
      : null;
    const tableNumber = rawNum !== null && Number.isInteger(rawNum) && rawNum > 0 ? rawNum : null;
    if (!tableId && tableNumber === null) {
      return { ok: false, error: 'Each Layout Position Requires A Table ID Or Table Number' };
    }
    const x = Number(pos.position_x);
    const y = Number(pos.position_y);
    const rot = pos.rotation === undefined || pos.rotation === null || pos.rotation === '' ? 0 : Number(pos.rotation);
    if (!Number.isFinite(x) || x < 0 || x > 20000 || !Number.isFinite(y) || y < 0 || y > 20000 || !Number.isFinite(rot)) {
      return { ok: false, error: 'Layout Coordinates Must Be Finite Numbers Within Canvas Bounds' };
    }
    cleanPositions.push({
      table_id: tableId,
      table_number: tableNumber,
      position_x: Math.round(x),
      position_y: Math.round(y),
      rotation: normalizeRotation(rot),
    });
  }

  return {
    ok: true,
    value: {
      id: typeof src.id === 'string' && src.id.trim() ? src.id.trim().slice(0, 80) : null,
      name,
      description,
      positions: cleanPositions,
    },
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
      res.setHeader('Allow', ['GET', 'POST', 'DELETE']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, req.method === 'GET' ? LIMITS.read : LIMITS.write)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const venueId = staff.venue_id;
    if (venueId === undefined || venueId === null || venueId === '') {
      return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
    }

    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const requestedVenueId = req.method === 'GET' ? req.query?.venue_id : (body.venue_id ?? req.query?.venue_id);
    if (requestedVenueId !== undefined && requestedVenueId !== null && requestedVenueId !== '') {
      if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Floor Presets')) return;
    }

    const sb = getSupabase();
    const { data: settingsRow, error: settingsErr } = await sb
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      console.error('[floor/presets] settings read failed:', settingsErr.message || settingsErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Floor Presets' });
    }

    const openGamePresets = normalizeOpenGamePresets(settingsRow?.desk_customization);
    const floorLayoutTemplates = normalizeFloorLayoutTemplates(settingsRow?.desk_customization);

    if (req.method === 'GET') {
      const kind = String(req.query?.kind || 'all').trim().toLowerCase();
      if (!['open_game', 'floor_layout', 'all'].includes(kind)) {
        return res.status(400).json({ success: false, error: 'Invalid Preset Kind' });
      }

      let recentGames = [];
      if (kind === 'open_game' || kind === 'all') {
        const { data: gameRows, error: gamesErr } = await sb
          .from('commander_games')
          .select('id, game_type, stakes, min_buyin, max_buyin, max_players, is_must_move, created_at, started_at')
          .eq('venue_id', venueId)
          .order('created_at', { ascending: false })
          .limit(60);
        if (gamesErr) {
          console.error('[floor/presets] recent games read failed:', gamesErr.message || gamesErr);
          return res.status(500).json({ success: false, error: 'Failed To Load Recent Game Templates' });
        }
        recentGames = deriveRecentGameConfigs(gameRows);
      }

      const payload = {
        limits: {
          max_open_game_presets: MAX_OPEN_GAME_PRESETS,
          max_floor_layout_templates: MAX_FLOOR_LAYOUT_TEMPLATES,
        },
      };
      if (kind === 'open_game' || kind === 'all') {
        payload.open_game_presets = openGamePresets;
        payload.recent_games = recentGames;
      }
      if (kind === 'floor_layout' || kind === 'all') {
        payload.floor_layout_templates = floorLayoutTemplates;
      }

      return res.status(200).json({ success: true, data: payload });
    }

    // Writes require manage_games permission (owner, manager, admin, dualrate, floor by default)
    if (denyUnlessPermission(res, staff, 'manage_games', 'Managing Floor Presets')) return;

    const kind = String(body.kind || req.query?.kind || '').trim().toLowerCase();
    if (!VALID_PRESET_KINDS.includes(kind)) {
      return res.status(400).json({ success: false, error: 'Preset Kind Must Be Open Game Or Floor Layout' });
    }

    const permKey = kind === 'floor_layout' ? 'edit_floor_layout' : 'open_games';
    const permLabel = kind === 'floor_layout' ? 'Editing Floor Layout Templates' : 'Managing Open Game Presets';
    if (!(await enforceVenueFloorPermission(sb, res, staff, permKey, permLabel, settingsRow?.desk_customization || null))) return;

    const deskKey = kind === 'open_game' ? 'open_game_presets' : 'floor_layout_templates';
    const existingList = kind === 'open_game' ? openGamePresets : floorLayoutTemplates;
    const maxItems = kind === 'open_game' ? MAX_OPEN_GAME_PRESETS : MAX_FLOOR_LAYOUT_TEMPLATES;

    if (req.method === 'POST') {
      const validation = kind === 'open_game'
        ? validateOpenGamePresetInput(body)
        : validateFloorLayoutTemplateInput(body);
      if (!validation.ok) {
        return res.status(400).json({ success: false, error: validation.error });
      }

      const val = validation.value;
      const nowIso = new Date().toISOString();
      const existingIdx = val.id ? existingList.findIndex((item) => item.id === val.id) : -1;
      const isUpdate = existingIdx >= 0;

      if (!isUpdate && existingList.length >= maxItems) {
        return res.status(400).json({
          success: false,
          error: kind === 'open_game'
            ? `Maximum Of ${MAX_OPEN_GAME_PRESETS} Open Game Presets Reached For This Venue`
            : `Maximum Of ${MAX_FLOOR_LAYOUT_TEMPLATES} Floor Layout Templates Reached For This Venue`,
        });
      }

      const record = {
        ...val,
        id: isUpdate ? val.id : crypto.randomUUID(),
        updated_at: nowIso,
      };

      const nextList = isUpdate
        ? existingList.map((item, idx) => (idx === existingIdx ? record : item))
        : [record, ...existingList];

      const patchRes = await patchDeskKeyIfUnchanged(sb, {
        venueId,
        readRow: settingsRow,
        path: [deskKey],
        value: nextList,
        updatedBy: staff.user_id || staff.id || null,
      });

      if (patchRes.conflict) {
        return res.status(409).json(DESK_CONFLICT_BODY);
      }
      if (patchRes.error) {
        console.error('[floor/presets] save failed:', patchRes.error.message || patchRes.error);
        return res.status(500).json({ success: false, error: 'Failed To Save Floor Preset' });
      }

      return res.status(isUpdate ? 200 : 201).json({
        success: true,
        data: {
          kind,
          item: record,
          [deskKey]: nextList,
        },
      });
    }

    // DELETE
    const targetId = String(req.query?.id || body.id || '').trim();
    if (!targetId) {
      return res.status(400).json({ success: false, error: 'Preset ID Is Required' });
    }
    const found = existingList.find((item) => item.id === targetId);
    if (!found) {
      return res.status(404).json({ success: false, error: 'Floor Preset Not Found' });
    }

    const nextList = existingList.filter((item) => item.id !== targetId);
    const patchRes = await patchDeskKeyIfUnchanged(sb, {
      venueId,
      readRow: settingsRow,
      path: [deskKey],
      value: nextList,
      updatedBy: staff.user_id || staff.id || null,
    });

    if (patchRes.conflict) {
      return res.status(409).json(DESK_CONFLICT_BODY);
    }
    if (patchRes.error) {
      console.error('[floor/presets] delete failed:', patchRes.error.message || patchRes.error);
      return res.status(500).json({ success: false, error: 'Failed To Delete Floor Preset' });
    }

    return res.status(200).json({
      success: true,
      data: {
        kind,
        deleted_id: targetId,
        [deskKey]: nextList,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[floor/presets] Error report failed:', _loggingErr?.message || _loggingErr); }
    console.error('[floor/presets] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
