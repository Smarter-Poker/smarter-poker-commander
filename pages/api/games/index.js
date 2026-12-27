/**
 * Commander Games API - POST /api/commander/games
 * Create a new cash game, link table atomically, and initialize seats.
 * Rolls back partial table/game state on any step failure (zero orphaned tables).
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { denyUnlessRole, SUPERVISOR_ROLES } from '../../../src/lib/commander/roleGuard';
import { guardWriteStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { floorTransaction } from '../../../src/lib/commander/floorOperationServer';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { maybeTriggerAutomatedTvTakeover } from '../../../src/lib/commander/tvAutoTakeover';
import {
  loadVenueJurisdictionSettings,
  evaluateJurisdictionGameCompliance,
} from '../../../src/lib/commander/jurisdictionCompliance';
import { validateGameConfigForJurisdiction } from '@smarter-poker/commander-shared/lib/commander/jurisdictionRules';

async function loadVenueJurisdictionWithPreset(supabase, venueId) {
  const base = await loadVenueJurisdictionSettings(supabase, venueId);
  let jurisdictionPreset = null;
  try {
    const query = supabase
      .from('commander_venue_settings')
      .select('jurisdiction_preset, texas_compliance_mode, charity_max_buyin')
      .eq('venue_id', venueId);
    const res = typeof query?.maybeSingle === 'function' ? await query.maybeSingle() : await query;
    if (res?.data?.jurisdiction_preset) {
      jurisdictionPreset = String(res.data.jurisdiction_preset);
    }
  } catch {
    // Fallback to base jurisdiction settings in isolated mocks
  }
  return {
    ...base,
    ...(jurisdictionPreset ? { jurisdiction_preset: jurisdictionPreset } : {}),
  };
}

function buildEffectiveGameJurisdictionInput(body = {}) {
  const raw = body && typeof body === 'object' ? body : {};
  const nested = raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings)
    ? raw.settings
    : {};
  return {
    ...nested,
    ...raw,
    rake_percent: raw.rake_percent ?? nested.rake_percent ?? 0,
    rake_cap: raw.rake_cap ?? nested.rake_cap ?? 0,
    collection_per_hand: raw.collection_per_hand ?? nested.collection_per_hand ?? raw.hand_collection ?? nested.hand_collection ?? 0,
    max_buyin: raw.max_buyin ?? nested.max_buyin ?? 0,
  };
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('games/index');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export const VALID_GAME_TYPES = [
  'nlh', 'nlhe', 'plo', 'plo4', 'plo5', 'plo6', 'plo8',
  'omaha', 'omaha8', 'o8', 'omaha_hi_lo', 'bigo', 'big_o',
  'limit', 'lhe', 'stud', 'stud8', 'razz', 'horse', 'mixed',
  'sd', 'short_deck', 'draw', '2-7', 'badugi', 'pineapple', 'other',
];

export function normalizeGameType(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\s+/g, '_');
}

// Auth: STAFF_WRITE - verified staff session required for POST
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    const _authResult = await guardWriteStaff(req, res);
    if (!_authResult) return;
    // Opening or mutating a game is floor/manager work; a dealer or cashier session used to
    // open one through this route (wave-2 QA A14).
    if (req.method === 'POST' && denyUnlessRole(res, _authResult, SUPERVISOR_ROLES, 'Opening A Game')) return;
    if ((req.method === 'PUT' || req.method === 'PATCH') && denyUnlessRole(res, _authResult, SUPERVISOR_ROLES, 'Updating A Game')) return;

    if (['PUT', 'PATCH'].includes(req.method)) {
      const bodyVenueId = req.body?.venue_id || (_authResult && typeof _authResult === 'object' ? _authResult.venue_id : null);
      if (bodyVenueId && denyCrossVenue(res, _authResult, { venue_id: bodyVenueId }, 'Game')) return;
      if (bodyVenueId) {
        const jurisdiction = await loadVenueJurisdictionWithPreset(getSupabase(), bodyVenueId);
        const presetCheck = validateGameConfigForJurisdiction(
          buildEffectiveGameJurisdictionInput(req.body),
          jurisdiction,
        );
        if (!presetCheck.valid) {
          return res.status(422).json({
            success: false,
            code: 'JURISDICTION_RULE_VIOLATION',
            error: {
              code: 'JURISDICTION_RULE_VIOLATION',
              message: presetCheck.violations[0],
              violations: presetCheck.violations,
              preset: presetCheck.preset,
            },
          });
        }
        const compliance = evaluateJurisdictionGameCompliance(jurisdiction, req.body || {}, { entityType: 'cash_game' });
        if (!compliance.allowed) {
          return res.status(compliance.status).json({
            success: false,
            code: compliance.code,
            error: { code: compliance.code, message: compliance.message, details: compliance.details },
          });
        }
      }
    }

    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    try {
      const {
        venue_id,
        table_id,
        game_type,
        stakes,
        min_buyin,
        max_buyin,
        max_players = 9,
        is_must_move = false,
        parent_game_id,
        settings = {},
      } = req.body || {};

      const effectiveVenueId = venue_id || (_authResult && typeof _authResult === 'object' ? _authResult.venue_id : null);
      const normalizedGameType = normalizeGameType(game_type);
      const trimmedStakes = String(stakes || '').trim();

      if (!effectiveVenueId || !normalizedGameType || !trimmedStakes) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Venue ID, Game Type, And Stakes Are Required',
          },
        });
      }

      // Fail-closed multi-tenant ownership enforcement
      if (denyCrossVenue(res, _authResult, { venue_id: effectiveVenueId }, 'Game')) return;

      // Statutory Jurisdiction Locks (State Jurisdiction Presets, Texas Ch. 47 Zero-Rake Hard-Lock & Charity Buy-In Cap)
      const jurisdiction = await loadVenueJurisdictionWithPreset(getSupabase(), effectiveVenueId);
      const presetCheck = validateGameConfigForJurisdiction(
        buildEffectiveGameJurisdictionInput(req.body),
        jurisdiction,
      );
      if (!presetCheck.valid) {
        return res.status(422).json({
          success: false,
          code: 'JURISDICTION_RULE_VIOLATION',
          error: {
            code: 'JURISDICTION_RULE_VIOLATION',
            message: presetCheck.violations[0],
            violations: presetCheck.violations,
            preset: presetCheck.preset,
          },
        });
      }
      const compliance = evaluateJurisdictionGameCompliance(jurisdiction, req.body || {}, { entityType: 'cash_game' });
      if (!compliance.allowed) {
        return res.status(compliance.status).json({
          success: false,
          code: compliance.code,
          error: { code: compliance.code, message: compliance.message, details: compliance.details },
        });
      }

      // Validate game type against built-in standard poker list OR venue's configured commander_game_types
      let isValidGameType = VALID_GAME_TYPES.includes(normalizedGameType);
      if (!isValidGameType) {
        const { data: customType, error: customTypeErr } = await getSupabase()
          .from('commander_game_types')
          .select('id, short_code')
          .eq('venue_id', effectiveVenueId)
          .neq('is_active', false)
          .ilike('short_code', normalizedGameType)
          .limit(1)
          .maybeSingle();
        if (customTypeErr) throw customTypeErr;
        if (customType) isValidGameType = true;
      }

      if (!isValidGameType) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: `Invalid Game Type. Supported Types Include: ${VALID_GAME_TYPES.slice(0, 14).join(', ').toUpperCase()}`,
          },
        });
      }

      const safeMaxPlayers = Math.min(10, Math.max(2, parseInt(max_players, 10) || 9));

      // Verify venue exists and has Commander enabled
      const { data: venue, error: venueError } = await getSupabase()
        .from('poker_venues')
        .select('id, commander_enabled')
        .eq('id', effectiveVenueId)
        .maybeSingle();

      if (venueError || !venue) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Venue Not Found' },
        });
      }

      if (!venue.commander_enabled) {
        return res.status(400).json({
          success: false,
          error: { code: 'VENUE_NOT_COMMANDER', message: 'Venue Is Not Using Commander' },
        });
      }

      return await floorTransaction(res, req.body.request_id, p_key => getSupabase().rpc('commander_floor_open', { p_key,
        p_venue: effectiveVenueId,
        p_game: {
          table_id: table_id || null, game_type: normalizedGameType, stakes: trimmedStakes,
          max_players: safeMaxPlayers, min_buyin: min_buyin ?? null, max_buyin: max_buyin ?? null,
          parent_game_id: is_must_move ? parent_game_id || null : null, settings,
        },
      }), 201, async (createdData) => {
        const gameLabel = `${normalizedGameType.toUpperCase()} ${trimmedStakes}`.trim();
        const tblNum = createdData?.table?.table_number || createdData?.game?.table_number || null;
        await maybeTriggerAutomatedTvTakeover(getSupabase(), {
          venueId: effectiveVenueId,
          flagKey: 'auto_new_game_takeover',
          kind: 'announcement',
          headline: `New Game Now Open: ${gameLabel}`,
          subtext: tblNum ? `Table ${tblNum} · Check In At The Brush Desk To Take A Seat` : 'Check In At The Brush Desk To Take A Seat',
          durationSeconds: 15,
          actor: _authResult?.display_name || _authResult?.name || 'Floor Staff',
          updatedBy: _authResult?.id || null,
        });
      });
    } catch (error) {
      console.warn('Commander games API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
      });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
