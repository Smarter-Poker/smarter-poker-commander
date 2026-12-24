/**
 * Physical Stream Deck / Bitfocus Companion Webhook API (Item #18)
 * POST /api/commander/tournaments/[id]/stream-deck
 *
 * Authentication:
 *   1. `x-stream-deck-token` header OR `Authorization: Bearer sd_...` verified
 *      via SHA-256 + `crypto.timingSafeEqual` against the tournament venue's
 *      `commander_venue_settings.desk_customization.tc_config.stream_deck_token_hash`.
 *   2. Fallback when no Stream Deck token header is supplied: `guardStaff(req, res)`
 *      requiring `owner | manager | td | floor` on the tournament's `venue_id`.
 *
 * Supported Actions:
 *   - `toggle_pause`
 *   - `pause`
 *   - `resume`
 *   - `start_final_hands`
 *   - `advance_final_hand`
 *   - `announce_clip` (broadcasts `tv_pa_callout` to venue TVs matching `takeover.js`)
 */
import crypto from 'node:crypto';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError, withApiErrorHandler } from '../../../../src/lib/apiErrorHandler';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { setDeskKey } from '../../../../src/lib/commander/deskCustomizationWrite';
import { normalizeTvZone } from '../../../../src/lib/commander/tvZones';
import { ANNOUNCEMENT_CLIPS } from '../../../../src/lib/commander/announcementVoices';
import { handleClockAction, VALID_ANNOUNCER_VOICES } from './clock';

const STREAM_DECK_STAFF_ROLES = ['owner', 'manager', 'td', 'floor'];
const CLOCK_ACTIONS = new Set(['pause', 'resume', 'start_final_hands', 'advance_final_hand']);
const RUNNING_STATES = ['running', 'final_table', 'hand_for_hand'];
const PA_CALLOUT_TTL_SECONDS = 60;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('tournaments/[id]/stream-deck');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function verifyStreamDeckTokenHash(rawToken, storedHexHash) {
  if (typeof rawToken !== 'string' || rawToken.length < 4 || rawToken.length > 256) return false;
  const cleanStored = String(storedHexHash || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanStored)) return false;
  const incomingHex = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex').toLowerCase();
  const a = Buffer.from(incomingHex, 'hex');
  const b = Buffer.from(cleanStored, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractStreamDeckHeaderToken(req) {
  const headerVal = req.headers?.['x-stream-deck-token'];
  const firstHeader = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (firstHeader !== undefined && firstHeader !== null && String(firstHeader).trim() !== '') {
    return { present: true, token: String(firstHeader).trim() };
  }
  const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization.trim() : '';
  const bearerMatch = authHeader.match(/^Bearer\s+(sd_\S+)$/i);
  if (bearerMatch) {
    return { present: true, token: bearerMatch[1].trim() };
  }
  return { present: false, token: '' };
}

function resolveRoutedVoice(bodyVoiceId, cleanZone, tournamentType, tcConfig) {
  const explicit = String(bodyVoiceId || '').trim().toLowerCase();
  if (VALID_ANNOUNCER_VOICES.includes(explicit)) return explicit;

  if (cleanZone && tcConfig?.voice_by_zone && typeof tcConfig.voice_by_zone === 'object') {
    const zoneVoice = String(tcConfig.voice_by_zone[cleanZone] || '').trim().toLowerCase();
    if (VALID_ANNOUNCER_VOICES.includes(zoneVoice)) return zoneVoice;
  }

  const normType = String(tournamentType || '').trim().toLowerCase();
  if (normType && tcConfig?.voice_by_tournament_type && typeof tcConfig.voice_by_tournament_type === 'object') {
    const typeVoice = String(tcConfig.voice_by_tournament_type[normType] || '').trim().toLowerCase();
    if (VALID_ANNOUNCER_VOICES.includes(typeVoice)) return typeVoice;
  }

  const defVoice = String(tcConfig?.default_announcer_voice || '').trim().toLowerCase();
  if (VALID_ANNOUNCER_VOICES.includes(defVoice)) return defVoice;

  return null;
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.write)) return;

    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    const { id: tournamentId } = req.query || {};
    if (!tournamentId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament ID Required' },
      });
    }

    const supabase = getSupabase();
    const tokenExtraction = extractStreamDeckHeaderToken(req);

    let staff = null;
    let tournament = null;
    let loadedVenueSettings = null;

    if (tokenExtraction.present) {
      if (tokenExtraction.token.length < 4 || tokenExtraction.token.length > 256) {
        return res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Invalid Stream Deck Token' },
        });
      }

      const { data: tRow, error: tErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, status, tournament_type, current_level, settings')
        .eq('id', tournamentId)
        .maybeSingle();

      if (tErr) {
        return res.status(503).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Tournament Read Unavailable' },
        });
      }
      if (!tRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
        });
      }
      tournament = tRow;

      const { data: vRow, error: vErr } = await supabase
        .from('commander_venue_settings')
        .select('desk_customization')
        .eq('venue_id', tournament.venue_id)
        .maybeSingle();

      if (vErr) {
        return res.status(503).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Venue Settings Read Unavailable' },
        });
      }
      loadedVenueSettings = vRow;

      const storedHash = vRow?.desk_customization?.tc_config?.stream_deck_token_hash;
      if (!verifyStreamDeckTokenHash(tokenExtraction.token, storedHash)) {
        return res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Invalid Or Revoked Stream Deck Token' },
        });
      }
    } else {
      staff = await guardStaff(req, res);
      if (!staff) return;

      const staffRole = String(staff.role || '').trim().toLowerCase();
      if (!STREAM_DECK_STAFF_ROLES.includes(staffRole)) {
        return res.status(403).json({
          success: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Stream Deck Controls Require Owner, Manager, TD, Or Floor Role',
          },
        });
      }

      const { data: tRow, error: tErr } = await supabase
        .from('commander_tournaments')
        .select('id, venue_id, name, status, tournament_type, current_level, settings')
        .eq('id', tournamentId)
        .maybeSingle();

      if (tErr) {
        return res.status(503).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Tournament Read Unavailable' },
        });
      }
      if (!tRow) {
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Tournament Not Found' },
        });
      }
      if (denyCrossVenue(res, staff, tRow)) return;
      tournament = tRow;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawAction = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';

    const actorStaff = staff || {
      id: null,
      venue_id: tournament.venue_id,
      role: 'td',
      name: 'Stream Deck',
      display_name: 'Stream Deck',
    };

    if (rawAction === 'toggle_pause') {
      let nextAction = null;
      if (tournament.status === 'paused') {
        nextAction = 'resume';
      } else if (RUNNING_STATES.includes(tournament.status)) {
        nextAction = 'pause';
      } else {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Tournament Clock Must Be Running Or Paused To Toggle',
          },
        });
      }
      return handleClockAction(
        {
          ...req,
          body: { ...body, action: nextAction },
        },
        res,
        tournamentId,
        actorStaff
      );
    }

    if (CLOCK_ACTIONS.has(rawAction)) {
      return handleClockAction(
        {
          ...req,
          body: { ...body, action: rawAction },
        },
        res,
        tournamentId,
        actorStaff
      );
    }

    if (rawAction === 'announce_clip') {
      if (!loadedVenueSettings) {
        const { data: vRow, error: vErr } = await supabase
          .from('commander_venue_settings')
          .select('desk_customization')
          .eq('venue_id', tournament.venue_id)
          .maybeSingle();
        if (vErr) {
          return res.status(503).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Venue Settings Read Unavailable' },
          });
        }
        loadedVenueSettings = vRow;
      }

      const tcConfig =
        loadedVenueSettings?.desk_customization?.tc_config
        && typeof loadedVenueSettings.desk_customization.tc_config === 'object'
          ? loadedVenueSettings.desk_customization.tc_config
          : {};
      const customClips = Array.isArray(tcConfig.custom_pa_clips) ? tcConfig.custom_pa_clips : [];

      const rawZone = body.target_zone ?? body.zone;
      const cleanZone =
        rawZone !== undefined && rawZone !== null && rawZone !== ''
          ? normalizeTvZone(rawZone)
          : '';
      if (cleanZone === null) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Invalid Target TV Zone' },
        });
      }

      const requestedClipId = typeof body.clip_id === 'string' ? body.clip_id.trim() : '';
      const matchedCustom = requestedClipId
        ? customClips.find((c) => c && String(c.id).trim() === requestedClipId)
        : null;
      if (requestedClipId && !matchedCustom && !Object.prototype.hasOwnProperty.call(ANNOUNCEMENT_CLIPS, requestedClipId)) {
        return res.status(404).json({
          success: false,
          error: { code: 'CLIP_NOT_FOUND', message: 'Custom PA Clip Not Found For This Room' },
        });
      }

      const rawClipKey = typeof body.clip_key === 'string'
        ? body.clip_key.trim().slice(0, 64)
        : (requestedClipId && Object.prototype.hasOwnProperty.call(ANNOUNCEMENT_CLIPS, requestedClipId) ? requestedClipId : '');
      const builtInMessage = rawClipKey && Object.prototype.hasOwnProperty.call(ANNOUNCEMENT_CLIPS, rawClipKey)
        ? ANNOUNCEMENT_CLIPS[rawClipKey]
        : '';
      const explicitMessage = typeof body.message === 'string'
        ? body.message.replace(/\s+/g, ' ').trim().slice(0, 180)
        : '';
      const cleanMessage =
        explicitMessage
        || (matchedCustom ? String(matchedCustom.label || 'Floor Announcement').trim().slice(0, 180) : '')
        || builtInMessage
        || '';

      if (!cleanMessage && !rawClipKey && !matchedCustom) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'PA Announcement Requires A Valid clip_id, clip_key, Or Message',
          },
        });
      }

      const cleanVoiceId = resolveRoutedVoice(body.voice_id, cleanZone, tournament.tournament_type, tcConfig);
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const actorName = actorStaff.display_name || actorStaff.name || 'Stream Deck';

      const paCallout = {
        id: crypto.randomUUID(),
        message: cleanMessage || rawClipKey,
        target_zone: cleanZone || null,
        chime: body.chime !== false,
        ...(rawClipKey ? { clip_key: rawClipKey } : {}),
        ...(matchedCustom ? { clip_id: String(matchedCustom.id), clip_url: String(matchedCustom.url) } : {}),
        ...(cleanVoiceId ? { voice_id: cleanVoiceId } : {}),
        tournament_id: tournament.id,
        triggered_at: nowIso,
        expires_at: new Date(nowMs + PA_CALLOUT_TTL_SECONDS * 1000).toISOString(),
        created_by: actorName,
      };

      const { error: saveErr } = await setDeskKey(supabase, {
        venueId: tournament.venue_id,
        path: ['tc_config', 'tv_pa_callout'],
        value: paCallout,
        updatedBy: staff?.id || null,
      });
      if (saveErr) {
        console.warn('[stream-deck] TV PA callout save error:', saveErr.message || saveErr);
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Broadcast Voice PA Announcement' },
        });
      }

      try {
        const { error: logErr } = await supabase.from('commander_activity_log').insert({
          venue_id: tournament.venue_id,
          event_type: 'tv_pa_callout',
          message: `Stream Deck PA Broadcast${cleanZone ? ` (${cleanZone})` : ''}`,
          detail: paCallout.message,
          actor_id: staff?.id || null,
          actor_name: actorName,
          metadata: paCallout,
        });
        if (logErr) {
          console.warn('[stream-deck] activity log warning:', logErr.message || logErr);
        }
      } catch (logCatchErr) {
        console.warn('[stream-deck] activity log exception:', logCatchErr?.message || logCatchErr);
      }

      return res.status(200).json({
        success: true,
        data: {
          action: 'announce_clip',
          pa_callout: paCallout,
        },
      });
    }

    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Unsupported Stream Deck Action' },
    });
  } catch (err) {
    reportApiError(err, req);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
    return undefined;
  }
}

export default withApiErrorHandler(handler);
