/**
 * Zero-Typing Wall TV Pairing API
 *
 * POST /api/commander/displays/pair
 *   Authenticated staff (DISPLAY_ROLES) claims a 6-character code displayed on
 *   commander.smarter.poker/tv and binds the wall TV to their venue + display mode.
 *
 * GET /api/commander/displays/pair?code=XXXXXX&device_id=tv-xxxxxx
 *   Polled by the unpaired Fire TV Stick on /tv. When staff has claimed the code
 *   within PAIR_CODE_TTL_MS (15 minutes), atomically burns the single-use code,
 *   mints a room-scoped 'kiosk' floor device credential (180-day revocable HMAC),
 *   and returns the credential + target display URL so the TV auto-launches.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, DISPLAY_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import {
  cleanDeviceName,
  cleanDeviceType,
  cleanDisplayMode,
  cleanRotationScreens,
} from '../../../src/lib/commander/displayRegistration';
import {
  DEVICE_CREDENTIAL_TTL_MS,
  readDeviceCredentialVersion,
  signDeviceCredential,
} from '../../../src/lib/commander/deviceCredential';
import {
  TV_ROTATIONS,
  normalizeOverscanPct,
  normalizeTvRotation,
} from '../../../src/lib/commander/tvViewportFit';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { broadcastTvPairClaimServer, broadcastTvSignalServer } from '../../../src/lib/commander/tvRealtimeServer';

export const PAIR_CODE_TTL_MS = 15 * 60 * 1000;
const PAIR_CODE_RE = /^[2-9A-HJ-NP-Z]{6}$/;
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

const MODE_TO_PATH = {
  waitlist: '/commander/displays/waitlist',
  tables: '/commander/displays/tables',
  promotions: '/commander/displays/promotions',
  high_hand: '/commander/displays/promotions',
  announcements: '/commander/displays/announcements',
  dealers: '/commander/displays/dealers',
  leaderboard: '/commander/displays/leaderboard',
  live_clock: '/commander/displays/live-clock',
  clock: '/commander/displays/combined',
  combined: '/commander/displays/combined',
  stream_overlay: '/commander/displays/stream-overlay',
};

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/pair');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function normalizePairCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

export function isValidPairCode(code) {
  return PAIR_CODE_RE.test(String(code || ''));
}

export function buildPairedTargetUrl(display) {
  if (!display || typeof display !== 'object') return '/commander/displays/waitlist';
  const mode = String(display.display_mode || 'waitlist').trim().toLowerCase();
  const effectiveScreen = mode === 'rotation'
    ? (Array.isArray(display.rotation_screens) && display.rotation_screens[0]
        ? String(display.rotation_screens[0]).trim().toLowerCase()
        : 'waitlist')
    : mode;

  const basePath = effectiveScreen === 'clock' && display.clock_tournament_id
    ? `/commander/tournaments/${encodeURIComponent(display.clock_tournament_id)}/clock-display`
    : (MODE_TO_PATH[effectiveScreen] || '/commander/displays/waitlist');

  const params = new URLSearchParams();
  if (display.device_id) params.set('device_id', String(display.device_id));
  if (display.venue_id) params.set('venue_id', String(display.venue_id));
  if (effectiveScreen === 'high_hand') params.set('screen', 'high_hand');
  if (effectiveScreen === 'clock' && !display.clock_tournament_id) params.set('layout', 'clock');
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

// Auth: POST requires STAFF (DISPLAY_ROLES); GET is rate-limited single-use code claim by paired device
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
      const staff = await guardStaff(req, res);
      if (!staff) return;
      if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Pairing A Display')) return;
      return handleClaimPost(req, res, staff);
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.auth)) return;
      return handlePollGet(req, res);
    }

    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[displays/pair] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}

async function handleClaimPost(req, res, staff) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const code = normalizePairCode(body.code || body.pair_code);
  if (!isValidPairCode(code)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_CODE', message: 'Enter The 6-Character Pairing Code Shown On The TV' },
    });
  }

  const venueId = body.venue_id || staff.venue_id;
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' },
    });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Display')) return;

  const rawDeviceId = typeof body.device_id === 'string' && body.device_id.trim()
    ? body.device_id.trim()
    : `tv-${code.toLowerCase()}`;
  if (!DEVICE_ID_RE.test(rawDeviceId)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_DEVICE_ID', message: 'Invalid Device Identifier' },
    });
  }

  const safeMode = cleanDisplayMode(body.display_mode || 'waitlist');
  if (!safeMode) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Unknown Display Mode' },
    });
  }
  const safeDeviceType = cleanDeviceType(body.device_type || 'tv') || 'tv';
  const safeDeviceName = cleanDeviceName(body.device_name, `Wall TV ${code.slice(0, 3)}`);
  const safeScreens = cleanRotationScreens(body.rotation_screens) || ['waitlist', 'high_hand', 'promotions'];
  const safeInterval = Math.min(300, Math.max(5, Number(body.rotation_interval) || 30));

  const rotDeg = body.rotation_deg !== undefined ? Number(body.rotation_deg) : 0;
  if (!TV_ROTATIONS.includes(rotDeg)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Rotation Must Be 0, 90, Or 270 Degrees' },
    });
  }
  const overscanPct = body.overscan_pct !== undefined ? normalizeOverscanPct(body.overscan_pct) : 0;

  let clockTournamentId = null;
  if (body.clock_tournament_id) {
    const tid = String(body.clock_tournament_id).trim();
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tid)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Tournament' },
      });
    }
    const { data: ev, error: evErr } = await getSupabase()
      .from('commander_tournaments')
      .select('id')
      .eq('id', tid)
      .eq('venue_id', venueId)
      .maybeSingle();
    if (evErr) throw evErr;
    if (!ev) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Tournament Is Unavailable In This Venue' },
      });
    }
    clockTournamentId = tid;
  }

  const nowIso = new Date().toISOString();

  const { data: existing, error: existingErr } = await getSupabase()
    .from('commander_table_displays')
    .select('id, venue_id, config')
    .eq('device_id', rawDeviceId)
    .maybeSingle();

  if (existingErr) throw existingErr;
  if (existing && denyCrossVenue(res, staff, existing, 'Display')) return;

  const baseCfg = existing?.config && typeof existing.config === 'object' && !Array.isArray(existing.config)
    ? existing.config
    : {};
  const nextCfg = {
    ...baseCfg,
    pair_code: code,
    paired_at: nowIso,
    rotation_deg: normalizeTvRotation(rotDeg),
    overscan_pct: overscanPct,
    ...(rotDeg === 90 || rotDeg === 270 ? { orientation: 'portrait' } : {}),
  };

  if (existing) {
    const { data: updated, error: updErr } = await getSupabase()
      .from('commander_table_displays')
      .update({
        venue_id: venueId,
        device_name: safeDeviceName,
        device_type: safeDeviceType,
        display_mode: safeMode,
        rotation_screens: safeScreens,
        rotation_interval: safeInterval,
        clock_tournament_id: clockTournamentId,
        config: nextCfg,
      })
      .eq('id', existing.id)
      .select()
      .maybeSingle();

    if (updErr) throw updErr;
    broadcastTvPairClaimServer({ pairCode: code });
    broadcastTvSignalServer({ venueId, event: 'config', payload: { pair_code: code, device_id: rawDeviceId } });
    return res.status(200).json({
      success: true,
      data: { display: updated, pair_code: code, device_id: rawDeviceId },
    });
  }

  const { data: created, error: insErr } = await getSupabase()
    .from('commander_table_displays')
    .insert({
      venue_id: venueId,
      table_id: null,
      device_id: rawDeviceId,
      device_name: safeDeviceName,
      device_type: safeDeviceType,
      display_mode: safeMode,
      rotation_screens: safeScreens,
      rotation_interval: safeInterval,
      clock_tournament_id: clockTournamentId,
      config: nextCfg,
      is_online: false,
      last_heartbeat: null,
    })
    .select()
    .maybeSingle();

  if (insErr) throw insErr;
  broadcastTvPairClaimServer({ pairCode: code });
  broadcastTvSignalServer({ venueId, event: 'config', payload: { pair_code: code, device_id: rawDeviceId } });
  return res.status(201).json({
    success: true,
    data: { display: created, pair_code: code, device_id: rawDeviceId },
  });
}

async function handlePollGet(req, res) {
  const code = normalizePairCode(req.query.code);
  const deviceId = typeof req.query.device_id === 'string' ? req.query.device_id.trim() : '';

  if (!isValidPairCode(code) || !DEVICE_ID_RE.test(deviceId)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_PARAMS', message: 'Valid Pairing Code And Device ID Are Required' },
    });
  }

  const { data: row, error } = await getSupabase()
    .from('commander_table_displays')
    .select('*')
    .eq('device_id', deviceId)
    .maybeSingle();

  if (error) throw error;
  if (!row) {
    return res.status(200).json({ success: true, data: { paired: false } });
  }

  const cfg = row.config && typeof row.config === 'object' && !Array.isArray(row.config)
    ? row.config
    : {};
  const storedCode = normalizePairCode(cfg.pair_code);
  const pairedAtMs = Date.parse(String(cfg.paired_at || ''));

  if (!storedCode || storedCode !== code || !Number.isFinite(pairedAtMs) || Date.now() - pairedAtMs > PAIR_CODE_TTL_MS) {
    return res.status(200).json({ success: true, data: { paired: false } });
  }

  // Read venue's current credential version before burning the single-use code.
  const verState = await readDeviceCredentialVersion(getSupabase(), row.venue_id);
  if (verState.error) {
    return res.status(503).json({
      success: false,
      error: { code: 'CREDENTIAL_UNAVAILABLE', message: 'Unable To Issue Device Credential Right Now' },
    });
  }

  const issuedAt = Date.now();
  const issuedIso = new Date(issuedAt).toISOString();

  // Atomically burn the single-use pair_code with a CAS predicate on
  // config->>pair_code BEFORE minting/returning a credential so concurrent
  // poll requests can never race and mint two credentials from one code.
  const burnedCfg = { ...cfg };
  delete burnedCfg.pair_code;
  burnedCfg.claimed_at = issuedIso;

  const { data: burnedRow, error: burnErr } = await getSupabase()
    .from('commander_table_displays')
    .update({
      config: burnedCfg,
      is_online: true,
      last_heartbeat: issuedIso,
    })
    .eq('id', row.id)
    .eq('venue_id', row.venue_id)
    .eq('config->>pair_code', code)
    .select('id')
    .maybeSingle();

  if (burnErr) throw burnErr;
  if (!burnedRow) {
    return res.status(200).json({ success: true, data: { paired: false } });
  }

  const token = signDeviceCredential({
    kind: 'kiosk',
    venue_id: row.venue_id,
    table_number: null,
    version: verState.version,
    issued_at: issuedAt,
    pairing_id: row.device_id,
  });
  const expiresAt = new Date(issuedAt + DEVICE_CREDENTIAL_TTL_MS).toISOString();

  return res.status(200).json({
    success: true,
    data: {
      paired: true,
      venue_id: row.venue_id,
      device_id: row.device_id,
      device_name: row.device_name,
      display_mode: row.display_mode,
      target_url: buildPairedTargetUrl(row),
      device_credential: token,
      expires_at: expiresAt,
    },
  });
}
