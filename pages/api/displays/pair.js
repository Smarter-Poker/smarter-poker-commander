/**
 * Unified TV Discovery, 6-Character Pairing Handshake, Zero-Typing /tv Pairing & Cast/QR Invite API
 *
 * GET  /api/commander/displays/pair?venue_id=X
 *   Staff (DISPLAY_ROLES): discover active unpaired TVs waiting on the same
 *   room network OR opened with this venue's pairing link.
 *
 * GET  /api/commander/displays/pair?code=XXXXXX&device_id=tv-xxxxxx
 *   Polled by an unpaired Fire TV Stick on /tv. When staff has claimed the code
 *   within PAIR_CODE_TTL_MS (15 minutes), atomically burns the single-use code,
 *   mints a room-scoped floor device credential, and returns target_url.
 *
 * POST /api/commander/displays/pair
 *   action: 'announce'      (Public TV): open a 15-min waiting session -> returns 6-char code + poll_secret
 *   action: 'poll'          (Public TV holding poll_secret): heartbeat waiting session & collect one-time credential once claimed
 *   action: 'claim'         (Staff DISPLAY_ROLES): claim any waiting TV by 6-char code -> registers TV & mints signed tv credential
 *   action: 'create_invite' (Staff DISPLAY_ROLES): register/select a TV & mint a 15-min one-time QR / Cast pairing link
 *   action: 'redeem_invite' (Public TV holding invite_token): atomically consume one-time invite -> mints signed tv credential
 *   (no action, code+venue) (Staff DISPLAY_ROLES): claim a 6-char code shown on /tv & bind TV display/rotation/overscan
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, deriveSessionSubkey } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, DISPLAY_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS, provenCallerKey } from '../../../src/lib/apiRateLimit';
import { countedCaller } from '../../../src/lib/requestPace/sharedAddressRoom.mjs';
import { TV_PAIR_POLL_LIMIT, TV_PAIR_POLL_ROOM_LIMIT } from '../../../src/lib/requestPace/publicRoomBudget.mjs';
import { trustedClientAddress } from '../../../src/lib/trustedClientAddress';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { logAction } from '../../../src/lib/commander/audit';
import {
  cleanDeviceType,
  cleanDisplayMode,
  cleanRotationScreens,
  cleanDeviceName,
} from '../../../src/lib/commander/displayRegistration';
import {
  DEVICE_CREDENTIAL_TTL_MS,
  extractPairingId,
  signDeviceCredential,
  parseDeviceCredential,
  readDeviceCredentialVersion,
  revokeSingleDeviceCredential,
} from '../../../src/lib/commander/deviceCredential';
import {
  pickRestorableTvConfig,
  pruneRemovedDevicesFromFleetSnapshot,
} from '../../../src/lib/commander/tvFleetCleanup';
import {
  TV_ROTATIONS,
  TV_TEXT_SCALE_PCTS,
  normalizeOverscanPct,
  normalizeTvRotation,
  normalizeTvTextScale,
} from '../../../src/lib/commander/tvViewportFit';
import {
  TV_PAIR_ALPHABET,
  TV_PAIR_CODE_LENGTH,
  TV_PAIR_TTL_MS,
  TV_INVITE_TTL_MS,
  TV_DISCOVERY_ACTIVE_MS,
  TV_CLAIM_PICKUP_TTL_MS,
  TV_PENDING_DEVICE_TYPE,
  TV_INVITE_DEVICE_TYPE,
  normalizePairCode as normalizeBeaconPairCode,
  formatPairCode,
  pendingDeviceId,
  inviteDeviceId,
  isInternalPairingRow,
  detectTvBrandFromUA,
  sanitizeScreenResolution,
  sanitizePairOrientation,
} from '../../../src/lib/commander/tvPairing';

export const PAIR_CODE_TTL_MS = 15 * 60 * 1000;
const PAIR_CODE_RE = /^[2-9A-HJ-NP-Z]{6}$/;
const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const NETWORK_SUBKEY_LABEL = 'tv-pair-network-v1';
const CLEANUP_AGE_MS = 20 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SAFE_DEVICE_ID_RE = /^[a-zA-Z0-9._:-]{2,128}$/;

const SCREEN_TO_PATH = {
  waitlist: '/commander/displays/waitlist',
  tables: '/commander/displays/tables',
  promotions: '/commander/displays/promotions',
  high_hand: '/commander/displays/promotions',
  announcements: '/commander/displays/announcements',
  dealers: '/commander/displays/dealers',
  leaderboard: '/commander/displays/leaderboard',
  live_clock: '/commander/displays/live-clock',
  clock: '/commander/displays/live-clock',
  combined: '/commander/displays/combined',
  stream_overlay: '/commander/displays/stream-overlay',
  'floor-wallboard': '/commander/displays/floor-wallboard',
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
    : (SCREEN_TO_PATH[effectiveScreen] || '/commander/displays/waitlist');

  const params = new URLSearchParams();
  if (display.device_id) params.set('device_id', String(display.device_id));
  if (display.venue_id) params.set('venue_id', String(display.venue_id));
  if (effectiveScreen === 'high_hand') params.set('screen', 'high_hand');
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function resolveIssuedAtAfterRevocation(revState, deviceId, nowMs) {
  const raw = deviceId && revState?.revoked_device_ids ? revState.revoked_device_ids[deviceId] : null;
  if (raw === null || raw === undefined) return nowMs;
  const revokedTs = typeof raw === 'number' ? raw : Date.parse(String(raw));
  return Number.isFinite(revokedTs) && revokedTs >= nowMs ? revokedTs + 1 : nowMs;
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || a.length !== b.length) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

export const TV_PAIR_SECRET_COOKIE_PREFIX = 'cc_tvpair_';

function tvPairSecretCookieName(code) {
  return `${TV_PAIR_SECRET_COOKIE_PREFIX}${normalizePairCode(code)}`;
}

function appendSetCookieHeader(res, cookieStr) {
  if (!res || typeof res.setHeader !== 'function') return;
  const prev = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  const list = Array.isArray(prev) ? prev : (prev ? [String(prev)] : []);
  res.setHeader('Set-Cookie', [...list, cookieStr]);
}

function setTvPairSecretCookie(req, res, code, pollSecret, maxAgeSec = 900) {
  const cleanCode = normalizePairCode(code);
  if (!cleanCode) return;
  const proto = String(req?.headers?.['x-forwarded-proto'] || '').toLowerCase();
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').toLowerCase();
  const secure = proto.includes('https') || host.endsWith('.smarter.poker') || host === 'smarter.poker';
  const parts = [
    `${tvPairSecretCookieName(cleanCode)}=${encodeURIComponent(String(pollSecret || ''))}`,
    'Path=/api',
    `Max-Age=${Math.max(0, Math.floor(Number(maxAgeSec) || 0))}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
  ];
  appendSetCookieHeader(res, parts.join('; '));
}

export function readTvPairPollSecret(req, code, body = null) {
  const headerVal = req?.headers?.['x-tv-poll-secret'];
  if (typeof headerVal === 'string' && headerVal.trim()) return headerVal.trim();
  if (body && typeof body.poll_secret === 'string' && body.poll_secret.trim()) {
    return body.poll_secret.trim();
  }
  if (typeof req?.query?.poll_secret === 'string' && req.query.poll_secret.trim()) {
    return req.query.poll_secret.trim();
  }
  const cookieName = tvPairSecretCookieName(code);
  if (req?.cookies && typeof req.cookies[cookieName] === 'string' && req.cookies[cookieName].trim()) {
    try {
      return decodeURIComponent(req.cookies[cookieName].trim());
    } catch {
      return req.cookies[cookieName].trim();
    }
  }
  const rawCookie = req?.headers?.cookie;
  if (typeof rawCookie === 'string' && rawCookie.includes(cookieName)) {
    for (const part of rawCookie.split(';')) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      if (trimmed.slice(0, eq).trim() === cookieName) {
        const val = trimmed.slice(eq + 1).trim();
        try {
          return decodeURIComponent(val);
        } catch {
          return val;
        }
      }
    }
  }
  return '';
}

export function extractClientIp(req) {
  // The limiter's rule: x-real-ip, else the rightmost forwarded hop. The
  // leftmost X-Forwarded-For value is whatever the caller wrote, and a TV
  // beacon is unauthenticated: reading it let a caller choose which room's
  // network its beacon appeared to be on.
  const raw = trustedClientAddress(req);
  if (!raw || raw === 'unknown') return '';
  return String(raw).trim().replace(/^::ffff:/i, '').toLowerCase();
}

export function computeNetworkHash(req) {
  const ip = extractClientIp(req);
  if (!ip) return '';
  try {
    return crypto
      .createHmac('sha256', deriveSessionSubkey(NETWORK_SUBKEY_LABEL))
      .update(ip)
      .digest('hex')
      .slice(0, 32);
  } catch {
    return '';
  }
}

function generatePairCode() {
  let code = '';
  for (let i = 0; i < TV_PAIR_CODE_LENGTH; i += 1) {
    code += TV_PAIR_ALPHABET[crypto.randomInt(0, TV_PAIR_ALPHABET.length)];
  }
  return code;
}

export function buildPairedRedirectUrl(display) {
  const mode = String(display?.display_mode || 'rotation').trim().toLowerCase();
  const screens = Array.isArray(display?.rotation_screens) ? display.rotation_screens : [];
  const screen = mode === 'rotation' ? String(screens[0] || 'waitlist').trim().toLowerCase() : mode;
  const tournamentId = display?.clock_tournament_id || null;
  const basePath = screen === 'clock' && tournamentId
    ? `/commander/tournaments/${encodeURIComponent(tournamentId)}/clock-display`
    : (SCREEN_TO_PATH[screen] || '/commander/displays/waitlist');
  const params = new URLSearchParams();
  if (display?.device_id) params.set('device_id', String(display.device_id));
  if (display?.venue_id !== undefined && display?.venue_id !== null) params.set('venue_id', String(display.venue_id));
  if (screen === 'high_hand') params.set('screen', 'high_hand');
  return `${basePath}?${params.toString()}`;
}

async function cleanupExpiredBeacons(supabase, nowMs) {
  try {
    const cutoff = new Date(nowMs - CLEANUP_AGE_MS).toISOString();
    const { error: cleanupErr } = await supabase
      .from('commander_table_displays')
      .delete()
      .in('device_type', [TV_PENDING_DEVICE_TYPE, TV_INVITE_DEVICE_TYPE])
      .is('venue_id', null)
      .lt('last_heartbeat', cutoff);
    if (cleanupErr) {
      console.warn('[displays/pair] beacon cleanup warning:', cleanupErr.message || cleanupErr);
    }
  } catch (err) {
    console.warn('[displays/pair] beacon cleanup exception:', err?.message || err);
  }
}

async function lookupVenueName(supabase, venueId) {
  try {
    const { data, error: venueNameErr } = await supabase
      .from('poker_venues')
      .select('id, name')
      .eq('id', venueId)
      .maybeSingle();
    if (venueNameErr) {
      console.warn('[displays/pair] venue name lookup warning:', venueNameErr.message || venueNameErr);
      return '';
    }
    return data?.name || '';
  } catch {
    return '';
  }
}

function parseOptionalVenueId(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : NaN;
}

function validateSafeCustomDeviceId(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const clean = String(raw).trim().slice(0, 128);
  if (!clean) return null;
  if (!SAFE_DEVICE_ID_RE.test(clean)) return false;
  if (clean.startsWith('tv-pair-') || clean.startsWith('tv-inv-')) return false;
  return clean;
}

async function upsertPairedTvRow({
  supabase,
  staff,
  venueId,
  requestedDeviceId,
  deviceName,
  deviceType,
  displayMode,
  rotationScreens,
  rotationInterval,
  clockTournamentId,
  rotationDeg,
  overscanPct,
  textScale,
  pairCode,
  pairedAt,
  pollSecretHash,
  telemetry,
  pairingId,
  markOnline,
  nowIso,
}) {
  const safeDeviceType = cleanDeviceType(deviceType || 'tv');
  const safeDisplayMode = cleanDisplayMode(displayMode || 'rotation');
  if (!safeDeviceType || !safeDisplayMode) {
    return {
      error: {
        status: 400,
        code: 'VALIDATION_ERROR',
        message: !safeDeviceType ? 'Unknown Device Type' : 'Unknown Display Mode',
      },
    };
  }

  let safeRotationDeg = undefined;
  if (rotationDeg !== undefined && rotationDeg !== null && rotationDeg !== '') {
    const rot = Number(rotationDeg);
    if (!TV_ROTATIONS.includes(rot)) {
      return {
        error: { status: 400, code: 'VALIDATION_ERROR', message: 'Rotation Must Be 0, 90, Or 270 Degrees' },
      };
    }
    safeRotationDeg = normalizeTvRotation(rot);
  }
  const safeOverscanPct = overscanPct !== undefined && overscanPct !== null && overscanPct !== ''
    ? normalizeOverscanPct(overscanPct)
    : undefined;
  let safeTextScale = undefined;
  if (textScale !== undefined && textScale !== null && textScale !== '') {
    const sc = Number(textScale);
    if (!TV_TEXT_SCALE_PCTS.includes(sc)) {
      return {
        error: { status: 400, code: 'VALIDATION_ERROR', message: 'Text Scale Must Be 100, 112, Or 125 Percent' },
      };
    }
    safeTextScale = normalizeTvTextScale(sc);
  }

  let validatedTournamentId = undefined;
  if (clockTournamentId !== undefined) {
    if (clockTournamentId === null || clockTournamentId === '') {
      validatedTournamentId = null;
    } else if (typeof clockTournamentId !== 'string' || !UUID_RE.test(clockTournamentId)) {
      return { error: { status: 400, code: 'VALIDATION_ERROR', message: 'Invalid Tournament' } };
    } else {
      const { data: ev, error: evErr } = await supabase
        .from('commander_tournaments')
        .select('id')
        .eq('id', clockTournamentId)
        .eq('venue_id', venueId)
        .maybeSingle();
      if (evErr) throw evErr;
      if (!ev) {
        return { error: { status: 400, code: 'VALIDATION_ERROR', message: 'Tournament Is Unavailable In This Venue' } };
      }
      validatedTournamentId = clockTournamentId;
    }
  }

  const customId = validateSafeCustomDeviceId(requestedDeviceId);
  if (customId === false) {
    return { error: { status: 400, code: 'VALIDATION_ERROR', message: 'Invalid Device ID Format' } };
  }
  const targetDeviceId = customId || `tv-${venueId}-${crypto.randomBytes(3).toString('hex')}`;
  const safeName = cleanDeviceName(deviceName, `Room TV ${targetDeviceId.slice(-4).toUpperCase()}`);
  const safeScreens = cleanRotationScreens(rotationScreens) || ['waitlist', 'high_hand', 'promotions'];
  const safeInterval = Math.min(300, Math.max(5, Number(rotationInterval) || 30));

  const { data: existing, error: existErr } = await supabase
    .from('commander_table_displays')
    .select('id, venue_id, device_id, device_type, config')
    .eq('device_id', targetDeviceId)
    .maybeSingle();
  if (existErr) throw existErr;

  if (existing) {
    if (isInternalPairingRow(existing)) {
      return { error: { status: 400, code: 'VALIDATION_ERROR', message: 'Reserved Device ID' } };
    }
    if (String(existing.venue_id) !== String(venueId)) {
      return { error: { status: 403, code: 'WRONG_VENUE', message: 'Display Belongs To A Different Venue' } };
    }
    const baseCfg = existing.config && typeof existing.config === 'object' && !Array.isArray(existing.config)
      ? { ...existing.config }
      : {};
    const previousPairingId = typeof baseCfg.pairing_id === 'string' && baseCfg.pairing_id.trim()
      ? baseCfg.pairing_id.trim()
      : null;
    if (pairingId) baseCfg.pairing_id = pairingId;
    if (pairCode) baseCfg.pair_code = pairCode;
    if (pairedAt) baseCfg.paired_at = pairedAt;
    if (pollSecretHash) baseCfg.poll_secret_hash = pollSecretHash;
    if (safeRotationDeg !== undefined) {
      baseCfg.rotation_deg = safeRotationDeg;
      if (safeRotationDeg === 90 || safeRotationDeg === 270) baseCfg.orientation = 'portrait';
    }
    if (safeOverscanPct !== undefined) baseCfg.overscan_pct = safeOverscanPct;
    if (safeTextScale !== undefined) baseCfg.text_scale = safeTextScale;
    if (telemetry) baseCfg.telemetry = { ...(baseCfg.telemetry || {}), ...telemetry };

    const patch = {
      device_name: safeName,
      device_type: safeDeviceType,
      display_mode: safeDisplayMode,
      rotation_screens: safeScreens,
      rotation_interval: safeInterval,
      config: baseCfg,
      ...(validatedTournamentId !== undefined ? { clock_tournament_id: validatedTournamentId } : {}),
      ...(markOnline ? { is_online: true, last_heartbeat: nowIso } : {}),
    };
    const { data: updated, error: updErr } = await supabase
      .from('commander_table_displays')
      .update(patch)
      .eq('id', existing.id)
      .eq('venue_id', venueId)
      .select()
      .maybeSingle();
    if (updErr) throw updErr;
    if (!updated) {
      return { error: { status: 500, code: 'SERVER_ERROR', message: 'Failed To Update Display' } };
    }
    if (previousPairingId && pairingId && previousPairingId !== pairingId && previousPairingId !== targetDeviceId) {
      try {
        const rev = await revokeSingleDeviceCredential(supabase, venueId, previousPairingId, { now: Date.now() });
        if (rev?.error) {
          console.warn('[displays/pair] re-pair old pairing_id revoke warning:', rev.error?.message || rev.error);
        }
      } catch (revErr) {
        console.warn('[displays/pair] re-pair old pairing_id revoke exception:', revErr?.message || revErr);
      }
    }
    return { display: updated, created: false };
  }

  const nextCfg = {};
  if (pairingId) nextCfg.pairing_id = pairingId;
  if (pairCode) nextCfg.pair_code = pairCode;
  if (pairedAt) nextCfg.paired_at = pairedAt;
  if (pollSecretHash) nextCfg.poll_secret_hash = pollSecretHash;
  if (safeRotationDeg !== undefined) {
    nextCfg.rotation_deg = safeRotationDeg;
    if (safeRotationDeg === 90 || safeRotationDeg === 270) nextCfg.orientation = 'portrait';
  }
  if (safeOverscanPct !== undefined) nextCfg.overscan_pct = safeOverscanPct;
  if (safeTextScale !== undefined) nextCfg.text_scale = safeTextScale;
  if (telemetry) nextCfg.telemetry = telemetry;

  const { data: inserted, error: insErr } = await supabase
    .from('commander_table_displays')
    .insert({
      venue_id: venueId,
      table_id: null,
      device_id: targetDeviceId,
      device_name: safeName,
      device_type: safeDeviceType,
      display_mode: safeDisplayMode,
      rotation_screens: safeScreens,
      rotation_interval: safeInterval,
      ...(validatedTournamentId !== undefined ? { clock_tournament_id: validatedTournamentId } : {}),
      is_online: Boolean(markOnline),
      last_heartbeat: markOnline ? nowIso : null,
      config: nextCfg,
    })
    .select()
    .maybeSingle();
  if (insErr) throw insErr;
  if (!inserted) {
    return { error: { status: 500, code: 'SERVER_ERROR', message: 'Failed To Register Display' } };
  }
  return { display: inserted, created: true };
}

async function handleDiscover(req, res) {
  const staff = await guardStaff(req, res);
  if (!staff) return;

  const staffVenueId = staff && staff !== true ? staff.venue_id : null;
  const venueId = req.query.venue_id || staffVenueId;
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' },
    });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Display')) return;
  if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Pairing A Display')) return;

  const supabase = getSupabase();
  const nowMs = Date.now();
  await cleanupExpiredBeacons(supabase, nowMs);

  const staffNetHash = computeNetworkHash(req);
  const activeCutoff = new Date(nowMs - TV_DISCOVERY_ACTIVE_MS).toISOString();

  const { data: rows, error } = await supabase
    .from('commander_table_displays')
    .select('device_id, device_name, device_type, last_heartbeat, config')
    .eq('device_type', TV_PENDING_DEVICE_TYPE)
    .is('venue_id', null)
    .gte('last_heartbeat', activeCutoff)
    .order('last_heartbeat', { ascending: false })
    .limit(50);

  if (error) {
    console.warn('[displays/pair] discover query error:', error.message || error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Search For TVs' },
    });
  }

  const discovered = [];
  for (const row of rows || []) {
    const cfg = row?.config && typeof row.config === 'object' ? row.config : {};
    if (cfg.claimed === true) continue;
    const expMs = cfg.expires_at ? Date.parse(cfg.expires_at) : 0;
    if (!Number.isFinite(expMs) || expMs <= nowMs) continue;
    const code = normalizeBeaconPairCode(cfg.pair_code);
    if (!code) continue;

    const matchesVenueLink = cfg.requested_venue_id !== null && cfg.requested_venue_id !== undefined
      && String(cfg.requested_venue_id) === String(venueId);
    const matchesSameNetwork = Boolean(staffNetHash && cfg.network_hash && timingSafeHexEqual(staffNetHash, cfg.network_hash));

    if (cfg.requested_venue_id != null ? !matchesVenueLink : !matchesSameNetwork) continue;

    const hbMs = row.last_heartbeat ? Date.parse(row.last_heartbeat) : nowMs;
    discovered.push({
      code,
      formatted_code: formatPairCode(code),
      tv_brand: cfg.tv_brand || row.device_name || 'Smart TV',
      screen_resolution: cfg.screen_resolution || '',
      orientation: cfg.orientation || 'landscape',
      match_reason: matchesVenueLink ? 'room_link' : 'same_network',
      last_seen_seconds_ago: Math.max(0, Math.round((nowMs - hbMs) / 1000)),
      expires_at: cfg.expires_at,
    });
  }

  return res.status(200).json({
    success: true,
    data: {
      discovered,
      scanned_at: new Date(nowMs).toISOString(),
      venue_pair_path: `/commander/displays/pair?venue=${encodeURIComponent(venueId)}`,
    },
  });
}

async function handleAnnounce(req, res, body) {
  const supabase = getSupabase();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + TV_PAIR_TTL_MS).toISOString();

  const requestedVenueId = parseOptionalVenueId(body.venue_id);
  if (Number.isNaN(requestedVenueId)) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid Venue ID' },
    });
  }

  let verifiedVenueId = null;
  if (requestedVenueId !== null) {
    const { data: venueRow, error: venueCheckErr } = await supabase
      .from('poker_venues')
      .select('id')
      .eq('id', requestedVenueId)
      .maybeSingle();
    if (venueCheckErr) {
      console.warn('[displays/pair] announce venue verify warning:', venueCheckErr.message || venueCheckErr);
    }
    if (!venueRow?.id || venueCheckErr) {
      return res.status(venueCheckErr ? 503 : 404).json({
        success: false,
        error: { code: 'VENUE_UNAVAILABLE', message: 'Check The Room Link And Try Again' },
      });
    }
    verifiedVenueId = venueRow.id;
  }

  const ua = typeof req?.headers?.['user-agent'] === 'string' ? req.headers['user-agent'] : '';
  const tvBrand = typeof body.tv_label === 'string' && body.tv_label.trim()
    ? body.tv_label.trim().slice(0, 60)
    : detectTvBrandFromUA(ua);
  const screenResolution = sanitizeScreenResolution(body.screen_resolution);
  const orientation = sanitizePairOrientation(body.orientation);
  const networkHash = computeNetworkHash(req);

  const clientPollSecret = typeof body.poll_secret === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(body.poll_secret.trim())
    ? body.poll_secret.trim()
    : '';
  const pollSecret = clientPollSecret || crypto.randomBytes(32).toString('base64url');
  const secretHash = sha256Hex(pollSecret);
  const beaconSource = body.source === 'tv_short' ? 'tv_short' : 'pair_screen';
  const preferredCode = body.preferred_code !== undefined && body.preferred_code !== null && body.preferred_code !== ''
    ? normalizeBeaconPairCode(String(body.preferred_code))
    : null;
  if (body.preferred_code !== undefined && body.preferred_code !== null && body.preferred_code !== '' && !preferredCode) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_CODE', message: 'Invalid Preferred Pairing Code' },
    });
  }
  const rawPreferredDeviceId = typeof body.preferred_device_id === 'string' && body.preferred_device_id.trim()
    ? body.preferred_device_id.trim()
    : '';
  const preferredDeviceId = rawPreferredDeviceId
    && DEVICE_ID_RE.test(rawPreferredDeviceId)
    && !isInternalPairingRow({ device_id: rawPreferredDeviceId })
    ? rawPreferredDeviceId
    : (beaconSource === 'tv_short' && preferredCode ? `tv-${preferredCode.toLowerCase()}` : null);

  await cleanupExpiredBeacons(supabase, nowMs);

  // If /tv announces its client-generated 6-char code so staff "Search For TVs"
  // discovers Fire TV Sticks and native Kiosk APKs automatically, refresh an
  // existing tv_short beacon for the same device or insert a new one cleanly.
  if (preferredCode) {
    const { data: claimedMatch, error: claimedErr } = await supabase
      .from('commander_table_displays')
      .select('id')
      .eq('config->>pair_code', preferredCode)
      .not('venue_id', 'is', null)
      .limit(1);
    if (claimedErr) {
      console.warn('[displays/pair] announce claimed code check error:', claimedErr.message || claimedErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Could Not Start TV Pairing Session' },
      });
    }
    if (Array.isArray(claimedMatch) && claimedMatch.length > 0) {
      return res.status(409).json({
        success: false,
        error: { code: 'CODE_IN_USE', message: 'Pairing Code Is Already Active - Generate A New Code' },
      });
    }

    const rowDeviceId = pendingDeviceId(preferredCode);
    const { data: existingBeacon, error: exErr } = await supabase
      .from('commander_table_displays')
      .select('id, config')
      .eq('device_id', rowDeviceId)
      .eq('device_type', TV_PENDING_DEVICE_TYPE)
      .is('venue_id', null)
      .maybeSingle();
    if (exErr) {
      console.warn('[displays/pair] announce preferred lookup error:', exErr.message || exErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Could Not Start TV Pairing Session' },
      });
    }
    if (existingBeacon) {
      const exCfg = existingBeacon.config && typeof existingBeacon.config === 'object' ? existingBeacon.config : {};
      const exExpMs = exCfg.expires_at ? Date.parse(exCfg.expires_at) : 0;
      const isExpired = !Number.isFinite(exExpMs) || exExpMs <= nowMs;
      const presentedSecret = readTvPairPollSecret(req, preferredCode, body);
      const ownsExistingSecret = Boolean(
        presentedSecret
        && exCfg.secret_hash
        && timingSafeHexEqual(sha256Hex(presentedSecret), exCfg.secret_hash)
      );
      if (isExpired) {
        const { error: delExpErr } = await supabase
          .from('commander_table_displays')
          .delete()
          .eq('id', existingBeacon.id);
        if (delExpErr) {
          console.warn('[displays/pair] announce expired beacon cleanup warning:', delExpErr.message || delExpErr);
        }
      } else if (
        beaconSource === 'tv_short'
        && exCfg.source === 'tv_short'
        && exCfg.claimed !== true
        && ownsExistingSecret
        && String(exCfg.requested_venue_id ?? null) === String(verifiedVenueId)
        && (!exCfg.preferred_device_id || exCfg.preferred_device_id === preferredDeviceId)
      ) {
        const refreshedCfg = {
          ...exCfg,
          network_hash: networkHash || exCfg.network_hash || '',
          screen_resolution: screenResolution || exCfg.screen_resolution || '',
          orientation: orientation || exCfg.orientation || 'landscape',
          tv_brand: tvBrand || exCfg.tv_brand || 'Smart TV Browser',
          expires_at: expiresAt,
        };
        const { error: refreshErr } = await supabase
          .from('commander_table_displays')
          .update({ last_heartbeat: nowIso, is_online: true, config: refreshedCfg })
          .eq('id', existingBeacon.id);
        if (refreshErr) {
          console.warn('[displays/pair] announce tv_short refresh warning:', refreshErr.message || refreshErr);
        }
        setTvPairSecretCookie(req, res, preferredCode, presentedSecret);
        return res.status(200).json({
          success: true,
          data: {
            code: preferredCode,
            formatted_code: formatPairCode(preferredCode),
            poll_secret: presentedSecret,
            expires_at: expiresAt,
            tv_brand: refreshedCfg.tv_brand,
            discoverable_by_network: Boolean(refreshedCfg.network_hash),
            venue_scoped: Boolean(exCfg.requested_venue_id),
            source: 'tv_short',
          },
        });
      } else {
        return res.status(409).json({
          success: false,
          error: { code: 'CODE_IN_USE', message: 'Pairing Code Is Already Active - Generate A New Code' },
        });
      }
    }

    const { data: insertedPref, error: prefErr } = await supabase
      .from('commander_table_displays')
      .insert({
        venue_id: null,
        table_id: null,
        device_id: rowDeviceId,
        device_name: tvBrand,
        device_type: TV_PENDING_DEVICE_TYPE,
        display_mode: 'rotation',
        rotation_screens: ['waitlist', 'high_hand', 'promotions'],
        rotation_interval: 30,
        is_online: true,
        last_heartbeat: nowIso,
        config: {
          pair_code: preferredCode,
          secret_hash: secretHash,
          network_hash: networkHash,
          requested_venue_id: verifiedVenueId,
          preferred_device_id: preferredDeviceId,
          source: beaconSource,
          screen_resolution: screenResolution,
          orientation,
          tv_brand: tvBrand,
          expires_at: expiresAt,
          claimed: false,
        },
      })
      .select('id')
      .maybeSingle();

    if (prefErr || !insertedPref) {
      if (prefErr?.code === '23505') {
        return res.status(409).json({
          success: false,
          error: { code: 'CODE_IN_USE', message: 'Pairing Code Is Already Active - Generate A New Code' },
        });
      }
      console.warn('[displays/pair] announce preferred insert error:', prefErr?.message || prefErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Could Not Start TV Pairing Session' },
      });
    }

    setTvPairSecretCookie(req, res, preferredCode, pollSecret);
    return res.status(201).json({
      success: true,
      data: {
        code: preferredCode,
        formatted_code: formatPairCode(preferredCode),
        poll_secret: pollSecret,
        expires_at: expiresAt,
        tv_brand: tvBrand,
        discoverable_by_network: Boolean(networkHash),
        venue_scoped: Boolean(verifiedVenueId),
        source: beaconSource,
      },
    });
  }

  let createdCode = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = generatePairCode();
    const rowDeviceId = pendingDeviceId(candidate);
    const { data: inserted, error } = await supabase
      .from('commander_table_displays')
      .insert({
        venue_id: null,
        table_id: null,
        device_id: rowDeviceId,
        device_name: tvBrand,
        device_type: TV_PENDING_DEVICE_TYPE,
        display_mode: 'rotation',
        rotation_screens: ['waitlist', 'high_hand', 'promotions'],
        rotation_interval: 30,
        is_online: true,
        last_heartbeat: nowIso,
        config: {
          pair_code: candidate,
          secret_hash: secretHash,
          network_hash: networkHash,
          requested_venue_id: verifiedVenueId,
          source: 'pair_screen',
          screen_resolution: screenResolution,
          orientation,
          tv_brand: tvBrand,
          expires_at: expiresAt,
          claimed: false,
        },
      })
      .select('id')
      .maybeSingle();

    if (!error && inserted) {
      createdCode = candidate;
      break;
    }
    if (error && error.code !== '23505') {
      console.warn('[displays/pair] announce insert error:', error.message || error);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Could Not Start TV Pairing Session' },
      });
    }
  }

  if (!createdCode) {
    return res.status(503).json({
      success: false,
      error: { code: 'CODE_ALLOCATION_FAILED', message: 'Could Not Generate A Pairing Code - Try Again' },
    });
  }

  setTvPairSecretCookie(req, res, createdCode, pollSecret);
  return res.status(201).json({
    success: true,
    data: {
      code: createdCode,
      formatted_code: formatPairCode(createdCode),
      poll_secret: pollSecret,
      expires_at: expiresAt,
      tv_brand: tvBrand,
      discoverable_by_network: Boolean(networkHash),
      venue_scoped: Boolean(verifiedVenueId),
    },
  });
}

async function handlePoll(req, res, body) {
  const code = normalizeBeaconPairCode(body.code);
  const pollSecret = typeof body.poll_secret === 'string' ? body.poll_secret.trim() : '';
  if (!code || !pollSecret || pollSecret.length < 16 || pollSecret.length > 128) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Valid Pairing Code And Secret Are Required' },
    });
  }

  const supabase = getSupabase();
  const rowDeviceId = pendingDeviceId(code);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { data: row, error } = await supabase
    .from('commander_table_displays')
    .select('id, device_id, device_type, config')
    .eq('device_id', rowDeviceId)
    .eq('device_type', TV_PENDING_DEVICE_TYPE)
    .is('venue_id', null)
    .maybeSingle();

  if (error) {
    console.warn('[displays/pair] poll read error:', error.message || error);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Failed To Check Pairing Status' },
    });
  }

  if (!row) {
    return res.status(404).json({
      success: false,
      data: { status: 'expired' },
      error: { code: 'PAIR_EXPIRED', message: 'Pairing Code Expired - Refreshing New Code' },
    });
  }

  const cfg = row.config && typeof row.config === 'object' ? row.config : {};
  const presentedHash = sha256Hex(pollSecret);
  if (!cfg.secret_hash || !timingSafeHexEqual(presentedHash, cfg.secret_hash)) {
    return res.status(403).json({
      success: false,
      error: { code: 'INVALID_SECRET', message: 'Pairing Session Secret Does Not Match' },
    });
  }

  // If staff has already claimed this TV, deliver the signed credential ONCE and delete the beacon.
  if (cfg.claimed === true && typeof cfg.claimed_credential === 'string' && cfg.claimed_credential) {
    const claimExpMs = cfg.claim_expires_at ? Date.parse(cfg.claim_expires_at) : 0;
    const { data: consumed, error: delErr } = await supabase
      .from('commander_table_displays')
      .delete()
      .eq('id', row.id)
      .eq('device_id', rowDeviceId)
      .select('id, config')
      .maybeSingle();

    if (delErr) {
      console.warn('[displays/pair] poll consume delete error:', delErr.message || delErr);
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Could Not Complete TV Pairing Handoff' },
      });
    }
    if (!consumed) {
      return res.status(404).json({
        success: false,
        data: { status: 'expired' },
        error: { code: 'PAIR_ALREADY_COLLECTED', message: 'Pairing Handoff Already Completed' },
      });
    }
    if (claimExpMs && claimExpMs <= nowMs) {
      return res.status(410).json({
        success: false,
        data: { status: 'expired' },
        error: { code: 'PAIR_EXPIRED', message: 'Pairing Handoff Timed Out - Generate A New Code' },
      });
    }

    const c = consumed.config || cfg;
    return res.status(200).json({
      success: true,
      data: {
        status: 'paired',
        device_credential: c.claimed_credential,
        device_id: c.claimed_device_id,
        venue_id: c.claimed_venue_id,
        venue_name: c.claimed_venue_name || '',
        device_name: c.claimed_device_name || '',
        display_mode: c.claimed_display_mode || 'rotation',
        expires_at: c.claimed_credential_expires_at || null,
        redirect_url: c.claimed_redirect_url,
      },
    });
  }

  const expMs = cfg.expires_at ? Date.parse(cfg.expires_at) : 0;
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    const { error: expiredDelErr } = await supabase
      .from('commander_table_displays')
      .delete()
      .eq('id', row.id);
    if (expiredDelErr) {
      console.warn('[displays/pair] expired beacon delete warning:', expiredDelErr.message || expiredDelErr);
    }
    return res.status(404).json({
      success: false,
      data: { status: 'expired' },
      error: { code: 'PAIR_EXPIRED', message: 'Pairing Code Expired - Refreshing New Code' },
    });
  }

  // Keep the waiting TV fresh in discovery results.
  const nextResolution = sanitizeScreenResolution(body.screen_resolution) || cfg.screen_resolution || '';
  const nextOrientation = body.orientation ? sanitizePairOrientation(body.orientation) : (cfg.orientation || 'landscape');
  const nextCfg = { ...cfg, screen_resolution: nextResolution, orientation: nextOrientation };

  const { error: hbUpdErr } = await supabase
    .from('commander_table_displays')
    .update({ last_heartbeat: nowIso, is_online: true, config: nextCfg })
    .eq('id', row.id);
  if (hbUpdErr) {
    console.warn('[displays/pair] waiting heartbeat update warning:', hbUpdErr.message || hbUpdErr);
  }

  return res.status(200).json({
    success: true,
    data: {
      status: 'waiting',
      code,
      formatted_code: formatPairCode(code),
      expires_at: cfg.expires_at,
    },
  });
}

async function handleClaim(req, res, body) {
  const staff = await guardStaff(req, res);
  if (!staff) return;

  const staffVenueId = staff && staff !== true ? staff.venue_id : null;
  const venueId = body.venue_id || staffVenueId;
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' },
    });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Display')) return;
  if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Pairing A Display')) return;

  const code = normalizeBeaconPairCode(body.code);
  if (!code) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_CODE', message: 'Enter The 6-Character Pairing Code Shown On The TV Screen' },
    });
  }

  const supabase = getSupabase();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const rowDeviceId = pendingDeviceId(code);

  const { data: pending, error: readErr } = await supabase
    .from('commander_table_displays')
    .select('id, device_id, device_name, device_type, config')
    .eq('device_id', rowDeviceId)
    .eq('device_type', TV_PENDING_DEVICE_TYPE)
    .is('venue_id', null)
    .maybeSingle();

  if (readErr) {
    console.warn('[displays/pair] claim read error:', readErr.message || readErr);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Could Not Look Up Pairing Code' },
    });
  }

  const cfg = pending?.config && typeof pending.config === 'object' ? pending.config : null;
  const expMs = cfg?.expires_at ? Date.parse(cfg.expires_at) : 0;
  if (!pending || !cfg || cfg.claimed === true || !Number.isFinite(expMs) || expMs <= nowMs) {
    return res.status(404).json({
      success: false,
      error: { code: 'CODE_NOT_FOUND', message: 'TV Pairing Code Not Found Or Expired. Check The Code On The TV And Try Again.' },
    });
  }

  if (cfg.requested_venue_id != null && denyCrossVenue(res, staff, { venue_id: cfg.requested_venue_id }, 'Display')) return;

  const revState = await readDeviceCredentialVersion(supabase, venueId);
  if (revState.error) {
    return res.status(503).json({
      success: false,
      error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Pair This TV Right Now - Try Again' },
    });
  }

  const isTvShortBeacon = cfg.source === 'tv_short';
  const customId = validateSafeCustomDeviceId(body.device_id);
  if (customId === false) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid Device ID Format' },
    });
  }
  const preferredShortId = isTvShortBeacon && typeof cfg.preferred_device_id === 'string' && DEVICE_ID_RE.test(cfg.preferred_device_id)
    ? cfg.preferred_device_id
    : (isTvShortBeacon ? `tv-${code.toLowerCase()}` : null);
  const targetDeviceId = customId || preferredShortId || `tv-${venueId}-${crypto.randomBytes(3).toString('hex')}`;

  const issueMs = resolveIssuedAtAfterRevocation(revState, targetDeviceId, nowMs);
  let token;
  let parsed;
  try {
    token = signDeviceCredential({
      kind: 'tv',
      venue_id: venueId,
      device_id: targetDeviceId,
      version: revState.version,
      issued_at: issueMs,
    });
    parsed = parseDeviceCredential(token, issueMs);
  } catch (signErr) {
    console.warn('[displays/pair] sign tv credential failed:', signErr?.message || signErr);
    return res.status(503).json({
      success: false,
      error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Pair This TV Right Now - Try Again' },
    });
  }

  const pairingId = parsed?.credential?.pairing_id || null;
  const credentialExpiresAt = parsed?.credential?.expires_at
    ? new Date(parsed.credential.expires_at).toISOString()
    : null;

  const telemetry = {
    ...(cfg.screen_resolution ? { viewport: cfg.screen_resolution } : {}),
    orientation: cfg.orientation || 'landscape',
    ...(cfg.tv_brand ? { tv_brand: cfg.tv_brand } : {}),
    reported_at: nowIso,
  };

  const result = await upsertPairedTvRow({
    supabase,
    staff,
    venueId,
    requestedDeviceId: targetDeviceId,
    deviceName: body.device_name || cfg.tv_brand || pending.device_name,
    deviceType: body.device_type || 'tv',
    displayMode: body.display_mode || 'rotation',
    rotationScreens: body.rotation_screens || ['waitlist', 'high_hand', 'promotions'],
    rotationInterval: body.rotation_interval || 30,
    clockTournamentId: body.clock_tournament_id,
    rotationDeg: body.rotation_deg,
    overscanPct: body.overscan_pct,
    textScale: body.text_scale,
    // For /tv beacons, also arm single-use GET pickup (pair_code + paired_at)
    // so Fire TV Sticks / native Kiosk APKs waiting on /tv launch seamlessly.
    pairCode: isTvShortBeacon ? code : undefined,
    pairedAt: isTvShortBeacon ? nowIso : undefined,
    pollSecretHash: isTvShortBeacon ? (cfg.secret_hash || null) : undefined,
    telemetry,
    pairingId,
    markOnline: true,
    nowIso,
  });

  if (result.error) {
    return res.status(result.error.status).json({
      success: false,
      error: { code: result.error.code, message: result.error.message },
    });
  }

  const display = result.display;
  const venueName = await lookupVenueName(supabase, venueId);
  const redirectUrl = buildPairedRedirectUrl(display);

  // Atomically mark the pending beacon claimed with a CAS guard on
  // config->>claimed = 'false' so concurrent staff clicks cannot double-claim
  // or overwrite the first staff member's TV credential handoff.
  const claimExpiresAt = new Date(nowMs + TV_CLAIM_PICKUP_TTL_MS).toISOString();
  const { data: claimedBeacon, error: claimUpdErr } = await supabase
    .from('commander_table_displays')
    .update({
      last_heartbeat: nowIso,
      config: {
        ...cfg,
        claimed: true,
        claimed_at: nowIso,
        claim_expires_at: claimExpiresAt,
        claimed_device_id: display.device_id,
        claimed_venue_id: venueId,
        claimed_venue_name: venueName,
        claimed_device_name: display.device_name,
        claimed_display_mode: display.display_mode,
        claimed_credential: token,
        claimed_credential_expires_at: credentialExpiresAt,
        claimed_redirect_url: redirectUrl,
      },
    })
    .eq('id', pending.id)
    .eq('config->>claimed', 'false')
    .select('id')
    .maybeSingle();

  if (claimUpdErr) {
    console.warn('[displays/pair] claim handoff update error:', claimUpdErr.message || claimUpdErr);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Display Saved, But TV Handoff Could Not Be Written' },
    });
  }
  if (!claimedBeacon) {
    if (result.created && display?.id) {
      const { error: rollbackDelErr } = await supabase
        .from('commander_table_displays')
        .delete()
        .eq('id', display.id);
      if (rollbackDelErr) {
        console.warn('[displays/pair] race orphan cleanup warning:', rollbackDelErr.message || rollbackDelErr);
      }
    }
    return res.status(409).json({
      success: false,
      error: { code: 'ALREADY_CLAIMED', message: 'This TV Pairing Code Was Already Claimed By Another Staff Member' },
    });
  }

  try {
    await logAction(
      { action: 'tv_paired', category: 'settings' },
      {
        venueId,
        staffId: staff.id,
        targetType: 'commander_device',
        targetId: display.device_id,
        targetName: display.device_name,
        metadata: { code_last3: code.slice(-3), display_mode: display.display_mode, pairing_id: pairingId },
        req,
      }
    );
  } catch { /* non-fatal audit warning */ }

  setTvPairSecretCookie(req, res, code, '', 0);
  return res.status(200).json({
    success: true,
    data: {
      paired: true,
      code,
      formatted_code: formatPairCode(code),
      display,
      redirect_url: redirectUrl,
    },
  });
}

async function handleCreateInvite(req, res, body) {
  const staff = await guardStaff(req, res);
  if (!staff) return;

  const staffVenueId = staff && staff !== true ? staff.venue_id : null;
  const venueId = body.venue_id || staffVenueId;
  if (!venueId) {
    return res.status(400).json({
      success: false,
      error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' },
    });
  }
  if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Display')) return;
  if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Pairing A Display')) return;

  const supabase = getSupabase();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  await cleanupExpiredBeacons(supabase, nowMs);

  let display = null;
  const customId = validateSafeCustomDeviceId(body.device_id);
  if (customId === false) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid Device ID Format' },
    });
  }

  // If inviting for an existing TV without overriding settings, keep its existing config.
  if (customId && body.reuse_existing === true) {
    const { data: existing, error: exErr } = await supabase
      .from('commander_table_displays')
      .select('*')
      .eq('device_id', customId)
      .maybeSingle();
    if (exErr) throw exErr;
    if (!existing || isInternalPairingRow(existing)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Display Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, existing, 'Display')) return;
    display = existing;
  } else {
    const upserted = await upsertPairedTvRow({
      supabase,
      staff,
      venueId,
      requestedDeviceId: customId,
      deviceName: body.device_name,
      deviceType: body.device_type || 'tv',
      displayMode: body.display_mode || 'rotation',
      rotationScreens: body.rotation_screens || ['waitlist', 'high_hand', 'promotions'],
      rotationInterval: body.rotation_interval || 30,
      clockTournamentId: body.clock_tournament_id,
      rotationDeg: body.rotation_deg,
      overscanPct: body.overscan_pct,
      textScale: body.text_scale,
      telemetry: null,
      pairingId: null,
      markOnline: false,
      nowIso,
    });
    if (upserted.error) {
      return res.status(upserted.error.status).json({
        success: false,
        error: { code: upserted.error.code, message: upserted.error.message },
      });
    }
    display = upserted.display;
  }

  const inviteToken = crypto.randomBytes(18).toString('base64url');
  const tokenHash = sha256Hex(inviteToken);
  const invRowId = inviteDeviceId(tokenHash.slice(0, 24));
  const expiresAt = new Date(nowMs + TV_INVITE_TTL_MS).toISOString();

  const { error: invErr } = await supabase
    .from('commander_table_displays')
    .insert({
      venue_id: null,
      table_id: null,
      device_id: invRowId,
      device_name: `Invite ${display.device_name || display.device_id}`.slice(0, 80),
      device_type: TV_INVITE_DEVICE_TYPE,
      display_mode: display.display_mode || 'rotation',
      rotation_screens: display.rotation_screens || ['waitlist', 'high_hand', 'promotions'],
      rotation_interval: display.rotation_interval || 30,
      is_online: false,
      last_heartbeat: nowIso,
      config: {
        token_hash: tokenHash,
        target_device_id: display.device_id,
        target_venue_id: venueId,
        created_by: staff.id || null,
        expires_at: expiresAt,
      },
    });

  if (invErr) {
    console.warn('[displays/pair] create_invite insert error:', invErr.message || invErr);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Could Not Create TV Pairing Invite' },
    });
  }

  const invitePath = `/commander/displays/pair?invite=${encodeURIComponent(inviteToken)}`;

  try {
    await logAction(
      { action: 'tv_pair_invite_created', category: 'settings' },
      {
        venueId,
        staffId: staff.id,
        targetType: 'commander_device',
        targetId: display.device_id,
        targetName: display.device_name,
        metadata: { expires_at: expiresAt },
        req,
      }
    );
  } catch { /* non-fatal audit warning */ }

  return res.status(201).json({
    success: true,
    data: {
      display,
      invite_token: inviteToken,
      invite_path: invitePath,
      expires_at: expiresAt,
    },
  });
}

async function handleRedeemInvite(req, res, body) {
  const inviteToken = typeof body.invite_token === 'string' ? body.invite_token.trim() : '';
  if (!inviteToken || inviteToken.length < 16 || inviteToken.length > 96) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_INVITE', message: 'Invalid TV Pairing Link' },
    });
  }

  const supabase = getSupabase();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const tokenHash = sha256Hex(inviteToken);
  const invRowId = inviteDeviceId(tokenHash.slice(0, 24));

  // Atomic one-time delete: prevents concurrent double-redemption.
  const { data: consumed, error: delErr } = await supabase
    .from('commander_table_displays')
    .delete()
    .eq('device_id', invRowId)
    .eq('device_type', TV_INVITE_DEVICE_TYPE)
    .is('venue_id', null)
    .select('id, config')
    .maybeSingle();

  if (delErr) {
    console.warn('[displays/pair] redeem_invite delete error:', delErr.message || delErr);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Could Not Redeem TV Pairing Link' },
    });
  }

  const cfg = consumed?.config && typeof consumed.config === 'object' ? consumed.config : null;
  if (!consumed || !cfg || !timingSafeHexEqual(tokenHash, cfg.token_hash || '')) {
    return res.status(404).json({
      success: false,
      error: { code: 'INVITE_EXPIRED', message: 'This TV Pairing Link Has Already Been Used Or Expired' },
    });
  }

  const expMs = cfg.expires_at ? Date.parse(cfg.expires_at) : 0;
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    return res.status(410).json({
      success: false,
      error: { code: 'INVITE_EXPIRED', message: 'This TV Pairing Link Has Expired' },
    });
  }

  const venueId = cfg.target_venue_id;
  const targetDeviceId = cfg.target_device_id;

  const { data: display, error: dispErr } = await supabase
    .from('commander_table_displays')
    .select('*')
    .eq('device_id', targetDeviceId)
    .eq('venue_id', venueId)
    .maybeSingle();

  if (dispErr) {
    console.warn('[displays/pair] redeem target read error:', dispErr.message || dispErr);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Could Not Load Target TV Display' },
    });
  }
  if (!display || isInternalPairingRow(display)) {
    return res.status(404).json({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Target TV Display Was Removed Before Pairing Finished' },
    });
  }

  const revState = await readDeviceCredentialVersion(supabase, venueId);
  if (revState.error) {
    return res.status(503).json({
      success: false,
      error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Verify Room Credentials - Try Again' },
    });
  }

  const issueMs = resolveIssuedAtAfterRevocation(revState, display.device_id, nowMs);
  let token;
  let parsed;
  try {
    token = signDeviceCredential({
      kind: 'tv',
      venue_id: venueId,
      device_id: display.device_id,
      version: revState.version,
      issued_at: issueMs,
    });
    parsed = parseDeviceCredential(token, issueMs);
  } catch (signErr) {
    console.warn('[displays/pair] redeem sign error:', signErr?.message || signErr);
    return res.status(503).json({
      success: false,
      error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Pair This TV Right Now - Try Again' },
    });
  }

  const pairingId = parsed?.credential?.pairing_id || null;
  const credentialExpiresAt = parsed?.credential?.expires_at
    ? new Date(parsed.credential.expires_at).toISOString()
    : null;
  const ua = typeof req?.headers?.['user-agent'] === 'string' ? req.headers['user-agent'] : '';
  const screenResolution = sanitizeScreenResolution(body.screen_resolution);
  const orientation = sanitizePairOrientation(body.orientation);

  const baseCfg = display.config && typeof display.config === 'object' && !Array.isArray(display.config)
    ? { ...display.config }
    : {};
  const previousPairingId = typeof baseCfg.pairing_id === 'string' && baseCfg.pairing_id.trim()
    ? baseCfg.pairing_id.trim()
    : null;
  if (pairingId) baseCfg.pairing_id = pairingId;
  baseCfg.telemetry = {
    ...(baseCfg.telemetry || {}),
    ...(screenResolution ? { viewport: screenResolution } : {}),
    orientation,
    tv_brand: detectTvBrandFromUA(ua),
    reported_at: nowIso,
  };

  const { error: redeemUpdErr } = await supabase
    .from('commander_table_displays')
    .update({
      is_online: true,
      last_heartbeat: nowIso,
      config: baseCfg,
    })
    .eq('id', display.id)
    .eq('venue_id', venueId);
  if (redeemUpdErr) {
    console.warn('[displays/pair] redeem online update warning:', redeemUpdErr.message || redeemUpdErr);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Could Not Finalize TV Connection' },
    });
  }

  // Auto-revoke superseded stick credential when re-pairing an existing TV slot.
  if (previousPairingId && pairingId && previousPairingId !== pairingId && previousPairingId !== display.device_id) {
    try {
      const rev = await revokeSingleDeviceCredential(supabase, venueId, previousPairingId, { now: nowMs });
      if (rev?.error) {
        console.warn('[displays/pair] redeem old pairing_id revoke warning:', rev.error?.message || rev.error);
      }
    } catch (revErr) {
      console.warn('[displays/pair] redeem old pairing_id revoke exception:', revErr?.message || revErr);
    }
  }

  const venueName = await lookupVenueName(supabase, venueId);
  const redirectUrl = buildPairedRedirectUrl(display);

  return res.status(200).json({
    success: true,
    data: {
      status: 'paired',
      device_credential: token,
      device_id: display.device_id,
      venue_id: venueId,
      venue_name: venueName,
      device_name: display.device_name || display.device_id,
      display_mode: display.display_mode || 'rotation',
      expires_at: credentialExpiresAt,
      redirect_url: redirectUrl,
    },
  });
}

/** The TV pairing poll's cap: one proven caller at one TV's pace, anyone else by address at a room of TVs. */
function applyTvPairPollLimit(req, res) {
  const caller = countedCaller(req, { limit: TV_PAIR_POLL_LIMIT, roomLimit: TV_PAIR_POLL_ROOM_LIMIT }, provenCallerKey(req));
  return applyRateLimit(caller.request, res, caller.limit);
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (req.query.code !== undefined || req.query.device_id !== undefined) {
        // A waiting TV polls every TV_PAIR_POLL_MS; a room powers on many at
        // once behind one address (src/lib/requestPace/publicRoomBudget.mjs).
        if (!applyTvPairPollLimit(req, res)) return;
        return await handlePollGet(req, res);
      }
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      return await handleDiscover(req, res);
    }

    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const action = String(body.action || '').trim().toLowerCase();
      if (action) {
        // Poll runs every TV_PAIR_POLL_MS on a waiting TV and shares the GET
        // poll's cap; every other action is a write.
        if (action === 'poll' ? !applyTvPairPollLimit(req, res) : !applyRateLimit(req, res, LIMITS.write)) return;

        if (action === 'announce') return await handleAnnounce(req, res, body);
        if (action === 'poll') return await handlePoll(req, res, body);
        if (action === 'claim') return await handleClaim(req, res, body);
        if (action === 'create_invite') return await handleCreateInvite(req, res, body);
        if (action === 'redeem_invite') return await handleRedeemInvite(req, res, body);

        return res.status(400).json({
          success: false,
          error: { code: 'UNKNOWN_ACTION', message: 'Unsupported TV Pairing Action' },
        });
      }

      if (!applyRateLimit(req, res, LIMITS.write)) return;
      const staff = await guardStaff(req, res);
      if (!staff) return;
      if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Pairing A Display')) return;
      return await handleClaimPost(req, res, staff);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({
      success: false,
      error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error /displays/pair]', err);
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
  if (!DEVICE_ID_RE.test(rawDeviceId) || isInternalPairingRow({ device_id: rawDeviceId })) {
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
  let safeTextScale = undefined;
  if (body.text_scale !== undefined && body.text_scale !== null && body.text_scale !== '') {
    const sc = Number(body.text_scale);
    if (!TV_TEXT_SCALE_PCTS.includes(sc)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Text Scale Must Be 100, 112, Or 125 Percent' },
      });
    }
    safeTextScale = normalizeTvTextScale(sc);
  }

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

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const supabase = getSupabase();

  // Optional duplicate-free hardware replacement: migrate settings from an
  // existing offline/old TV and cleanly retire the old duplicate row.
  const replaceDeviceId = typeof body.replace_device_id === 'string'
    ? body.replace_device_id.trim().slice(0, 128)
    : '';
  let replacedRow = null;
  if (replaceDeviceId) {
    if (isInternalPairingRow({ device_id: replaceDeviceId })) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Replacement Target TV' },
      });
    }
    const { data: oldRow, error: oldErr } = await supabase
      .from('commander_table_displays')
      .select('id, venue_id, device_id, device_name, device_type, display_mode, rotation_screens, rotation_interval, clock_tournament_id, config, assignment_locked, assignment_version, updated_at, last_heartbeat')
      .eq('device_id', replaceDeviceId)
      .maybeSingle();
    if (oldErr) throw oldErr;
    if (!oldRow || isInternalPairingRow(oldRow)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'TV To Replace Was Not Found' },
      });
    }
    if (denyCrossVenue(res, staff, oldRow, 'Display')) return;
    if (oldRow.assignment_locked || (oldRow.last_heartbeat && !(Date.parse(oldRow.last_heartbeat) <= nowMs - 120_000))) {
      return res.status(409).json({
        success: false,
        error: { code: 'TV_UNAVAILABLE', message: 'Only An Offline, Unlocked TV Can Be Replaced' },
      });
    }
    replacedRow = oldRow;
  }

  const effectiveDeviceName = (typeof body.device_name === 'string' && body.device_name.trim())
    ? safeDeviceName
    : (replacedRow?.device_name || safeDeviceName);
  const effectiveMode = replacedRow && body.inherit_replaced_settings !== false && !body.override_replaced_mode
    ? (cleanDisplayMode(replacedRow.display_mode) || safeMode)
    : safeMode;
  const effectiveScreens = replacedRow && body.inherit_replaced_settings !== false && Array.isArray(replacedRow.rotation_screens) && replacedRow.rotation_screens.length > 0
    ? (cleanRotationScreens(replacedRow.rotation_screens) || safeScreens)
    : safeScreens;
  const effectiveInterval = replacedRow && body.inherit_replaced_settings !== false && Number.isFinite(Number(replacedRow.rotation_interval))
    ? Math.min(300, Math.max(5, Number(replacedRow.rotation_interval)))
    : safeInterval;
  // Auto-follow always resolves the current event. An inherited pin would
  // otherwise keep the retired stick's event attached to the new assignment.
  const effectiveTournamentId = effectiveMode === 'live_clock' ? null
    : clockTournamentId || (replacedRow && body.inherit_replaced_settings !== false ? (replacedRow.clock_tournament_id || null) : null);

  // Check whether an active waiting beacon exists for this 6-char code
  // (from /commander/displays/pair OR a /tv Fire TV Stick).
  const beaconRowId = pendingDeviceId(code);
  let waitingBeacon = null;
  if (beaconRowId) {
    const { data: bRow, error: bRowErr } = await supabase
      .from('commander_table_displays')
      .select('id, device_id, device_name, config')
      .eq('device_id', beaconRowId)
      .eq('device_type', TV_PENDING_DEVICE_TYPE)
      .is('venue_id', null)
      .maybeSingle();
    if (bRowErr) {
      throw bRowErr;
    }
    const bCfg = bRow?.config && typeof bRow.config === 'object' ? bRow.config : null;
    const bExpMs = bCfg?.expires_at ? Date.parse(bCfg.expires_at) : 0;
    if (bRow) {
      if (!bCfg || bCfg.claimed === true || !Number.isFinite(bExpMs) || bExpMs <= nowMs) {
        return res.status(409).json({
          success: false,
          error: { code: 'CODE_INACTIVE', message: 'Ask The TV To Show A New Pairing Code' },
        });
      }
      if (bCfg.requested_venue_id != null && denyCrossVenue(res, staff, { venue_id: bCfg.requested_venue_id }, 'Display')) return;
      waitingBeacon = { row: bRow, cfg: bCfg };
    }
  }

  const { data: existing, error: existingErr } = await supabase
    .from('commander_table_displays')
    .select('id, venue_id, config')
    .eq('device_id', rawDeviceId)
    .maybeSingle();

  if (existingErr) throw existingErr;
  if (existing && denyCrossVenue(res, staff, existing, 'Display')) return;

  if (existing && replacedRow) {
    return res.status(409).json({
      success: false,
      error: { code: 'TV_ALREADY_REGISTERED', message: 'Pair A New TV To Replace The Offline TV' },
    });
  }

  // If the waiting TV is on /commander/displays/pair (polling POST action:'poll'),
  // also mint its signed TV credential so it wakes up and launches instead of
  // hanging forever when staff pairs its code through PairTvByCodeBar.
  let beaconTvToken = null;
  let beaconPairingId = null;
  let beaconCredExpiresAt = null;
  if (waitingBeacon && waitingBeacon.cfg.source !== 'tv_short') {
    const revState = await readDeviceCredentialVersion(supabase, venueId);
    if (!revState.error) {
      try {
        const issueMs = resolveIssuedAtAfterRevocation(revState, rawDeviceId, nowMs);
        beaconTvToken = signDeviceCredential({
          kind: 'tv',
          venue_id: venueId,
          device_id: rawDeviceId,
          version: revState.version,
          issued_at: issueMs,
        });
        const parsedBeacon = parseDeviceCredential(beaconTvToken, issueMs);
        beaconPairingId = parsedBeacon?.credential?.pairing_id || null;
        beaconCredExpiresAt = parsedBeacon?.credential?.expires_at
          ? new Date(parsedBeacon.credential.expires_at).toISOString()
          : null;
      } catch (signErr) {
        console.warn('[displays/pair] PairTvByCodeBar beacon sign warning:', signErr?.message || signErr);
      }
    }
  }

  if (waitingBeacon && waitingBeacon.cfg.source !== 'tv_short' && !beaconTvToken) {
    // A signing outage must never downgrade a protected beacon to public code pickup.
    return res.status(503).json({
      success: false,
      error: { code: 'SIGNING_UNAVAILABLE', message: 'Could Not Pair This TV Right Now' },
    });
  }
  const useBeaconSecretHandoff = Boolean(waitingBeacon && waitingBeacon.cfg.source !== 'tv_short' && beaconTvToken);
  const inheritedCfg = replacedRow && body.inherit_replaced_settings !== false
    ? pickRestorableTvConfig(replacedRow.config)
    : {};
  const baseCfg = existing?.config && typeof existing.config === 'object' && !Array.isArray(existing.config)
    ? existing.config
    : {};
  const previousPairingId = typeof baseCfg.pairing_id === 'string' && baseCfg.pairing_id.trim()
    ? baseCfg.pairing_id.trim()
    : null;
  const nextCfg = {
    ...inheritedCfg,
    ...baseCfg,
    // Only arm GET ?code= pickup when the TV is on /tv (no poll_secret beacon);
    // for /commander/displays/pair TVs, credential delivery is protected by the
    // 256-bit poll_secret on POST action:'poll' so an unauthenticated GET cannot
    // race and steal a second credential.
    ...(useBeaconSecretHandoff
      ? {}
      : {
          pair_code: code,
          paired_at: nowIso,
          ...(waitingBeacon?.cfg?.secret_hash ? { poll_secret_hash: waitingBeacon.cfg.secret_hash } : {}),
        }),
    rotation_deg: body.rotation_deg !== undefined ? normalizeTvRotation(rotDeg) : (inheritedCfg.rotation_deg ?? normalizeTvRotation(rotDeg)),
    overscan_pct: body.overscan_pct !== undefined ? overscanPct : (inheritedCfg.overscan_pct ?? overscanPct),
    ...(safeTextScale !== undefined ? { text_scale: safeTextScale } : {}),
    ...(rotDeg === 90 || rotDeg === 270 ? { orientation: 'portrait' } : {}),
    ...(beaconPairingId ? { pairing_id: beaconPairingId } : {}),
  };

  let savedDisplay = null;
  let statusCode = 201;

  if (existing) {
    const { data: updated, error: updErr } = await supabase
      .from('commander_table_displays')
      .update({
        venue_id: venueId,
        device_name: effectiveDeviceName,
        device_type: safeDeviceType,
        display_mode: effectiveMode,
        rotation_screens: effectiveScreens,
        rotation_interval: effectiveInterval,
        clock_tournament_id: effectiveTournamentId,
        config: nextCfg,
      })
      .eq('id', existing.id)
      .select()
      .maybeSingle();

    if (updErr) throw updErr;
    savedDisplay = updated;
    statusCode = 200;
    if (previousPairingId && beaconPairingId && previousPairingId !== beaconPairingId && previousPairingId !== rawDeviceId) {
      try {
        const rev = await revokeSingleDeviceCredential(supabase, venueId, previousPairingId, { now: nowMs });
        if (rev?.error) {
          console.warn('[displays/pair] claim-post old pairing_id revoke warning:', rev.error?.message || rev.error);
        }
      } catch (revErr) {
        console.warn('[displays/pair] claim-post old pairing_id revoke exception:', revErr?.message || revErr);
      }
    }
  } else {
    const values = {
      venue_id: venueId,
      table_id: null,
      device_id: rawDeviceId,
      device_name: effectiveDeviceName,
      device_type: safeDeviceType,
      display_mode: effectiveMode,
      rotation_screens: effectiveScreens,
      rotation_interval: effectiveInterval,
      clock_tournament_id: effectiveTournamentId,
      config: nextCfg,
      is_online: false,
      last_heartbeat: null,
    };
    let write;
    if (replacedRow) {
      // Rebind the same device slot in one statement. A racing heartbeat, lock,
      // assignment change or second replacement must leave both sticks intact.
      write = supabase.from('commander_table_displays')
        .update({ ...values, updated_at: nowIso, reported_screen: null, reported_tournament_id: null, reported_at: null })
        .eq('id', replacedRow.id)
        .eq('venue_id', venueId)
        .eq('device_id', replacedRow.device_id);
      for (const column of ['last_heartbeat', 'updated_at', 'assignment_version']) {
        write = replacedRow[column] == null ? write.is(column, null) : write.eq(column, replacedRow[column]);
      }
    } else {
      write = supabase.from('commander_table_displays').insert(values);
    }
    const { data: created, error: insErr } = await write.select().maybeSingle();
    if (insErr && !['PT409', '23505'].includes(insErr.code)) throw insErr;
    if (!created || insErr) {
      return res.status(409).json({
        success: false,
        error: { code: 'TV_CHANGED', message: 'TV Status Changed. Refresh The Device List Before Pairing.' },
      });
    }
    savedDisplay = created;
    statusCode = 201;
  }

  if (replacedRow && savedDisplay) {
    const oldCfg = replacedRow.config && typeof replacedRow.config === 'object' ? replacedRow.config : null;
    const oldRevokeIds = Array.from(new Set(
      [oldCfg?.pairing_id, String(replacedRow.device_id || '')].filter((id) => id && extractPairingId(String(id)))
    ));
    for (const pid of oldRevokeIds) {
      try {
        await revokeSingleDeviceCredential(supabase, venueId, String(pid), { now: nowMs, updatedBy: staff?.id || null });
      } catch (revErr) {
        console.warn('[displays/pair] replaced TV revoke warning:', revErr?.message || revErr);
      }
    }
    await pruneRemovedDevicesFromFleetSnapshot(supabase, venueId, [replacedRow.device_id], {
      updatedBy: staff?.id || null,
    });
    try {
      await logAction(
        { action: 'tv_replaced_on_pair', category: 'settings' },
        {
          venueId,
          staffId: staff?.id || null,
          targetType: 'commander_device',
          targetId: savedDisplay.device_id,
          targetName: savedDisplay.device_name || savedDisplay.device_id,
          metadata: { replaced_device_id: replacedRow.device_id, replaced_name: replacedRow.device_name || '' },
          req,
        }
      );
    } catch { /* non-fatal audit warning */ }
  }

  // Finalize cross-protocol handoff on any waiting beacon for this 6-char code.
  if (waitingBeacon && savedDisplay) {
    if (waitingBeacon.cfg.source === 'tv_short') {
      const { error: shortClaimErr } = await supabase
        .from('commander_table_displays')
        .update({
          last_heartbeat: nowIso,
          config: { ...waitingBeacon.cfg, claimed: true, claimed_at: nowIso },
        })
        .eq('id', waitingBeacon.row.id);
      if (shortClaimErr) {
        console.warn('[displays/pair] tv_short beacon close warning:', shortClaimErr.message || shortClaimErr);
      }
    } else if (beaconTvToken) {
      const venueName = await lookupVenueName(supabase, venueId);
      const redirectUrl = buildPairedRedirectUrl(savedDisplay);
      const claimExpiresAt = new Date(nowMs + TV_CLAIM_PICKUP_TTL_MS).toISOString();
      const { error: beaconHandoffErr } = await supabase
        .from('commander_table_displays')
        .update({
          last_heartbeat: nowIso,
          config: {
            ...waitingBeacon.cfg,
            claimed: true,
            claimed_at: nowIso,
            claim_expires_at: claimExpiresAt,
            claimed_device_id: savedDisplay.device_id,
            claimed_venue_id: venueId,
            claimed_venue_name: venueName,
            claimed_device_name: savedDisplay.device_name,
            claimed_display_mode: savedDisplay.display_mode,
            claimed_credential: beaconTvToken,
            claimed_credential_expires_at: beaconCredExpiresAt,
            claimed_redirect_url: redirectUrl,
          },
        })
        .eq('id', waitingBeacon.row.id)
        .eq('config->>claimed', 'false');
      if (beaconHandoffErr) {
        console.warn('[displays/pair] PairTvByCodeBar beacon handoff warning:', beaconHandoffErr.message || beaconHandoffErr);
      }
    }
  }

  return res.status(statusCode).json({
    success: true,
    data: {
      display: savedDisplay,
      pair_code: code,
      device_id: rawDeviceId,
      ...(replacedRow ? { replaced_device_id: replacedRow.device_id } : {}),
    },
  });
}

async function handlePollGet(req, res) {
  const code = normalizePairCode(req.query.code);
  const deviceId = typeof req.query.device_id === 'string' ? req.query.device_id.trim() : '';

  if (!isValidPairCode(code) || !DEVICE_ID_RE.test(deviceId) || isInternalPairingRow({ device_id: deviceId })) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_PARAMS', message: 'Valid Pairing Code And Device ID Are Required' },
    });
  }

  const supabase = getSupabase();
  const { data: row, error } = await supabase
    .from('commander_table_displays')
    .select('*')
    .eq('device_id', deviceId)
    .maybeSingle();

  if (error) throw error;
  if (!row) {
    // Keep any tv_short discovery beacon warm while /tv waits >90s so the TV
    // never drops out of staff "Search For TVs" during the 15-minute window.
    const beaconId = pendingDeviceId(code);
    if (beaconId) {
      const { data: beacon, error: beaconReadErr } = await supabase
        .from('commander_table_displays')
        .select('id, last_heartbeat, config')
        .eq('device_id', beaconId)
        .eq('device_type', TV_PENDING_DEVICE_TYPE)
        .is('venue_id', null)
        .maybeSingle();
      if (beaconReadErr) {
        console.warn('[displays/pair] tv_short poll beacon read warning:', beaconReadErr.message || beaconReadErr);
      }
      if (beacon && beacon.config?.source === 'tv_short' && beacon.config?.claimed !== true) {
        const lastMs = beacon.last_heartbeat ? Date.parse(beacon.last_heartbeat) : 0;
        if (!Number.isFinite(lastMs) || Date.now() - lastMs > 25_000) {
          const { error: warmErr } = await supabase
            .from('commander_table_displays')
            .update({ last_heartbeat: new Date().toISOString(), is_online: true })
            .eq('id', beacon.id);
          if (warmErr) {
            console.warn('[displays/pair] tv_short beacon keepalive warning:', warmErr.message || warmErr);
          }
        }
      }
    }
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

  // H-35: Require the TV's 256-bit poll_secret (HttpOnly cookie or x-tv-poll-secret nonce)
  // verified in constant time against poll_secret_hash BEFORE burning pair_code or minting
  // a device_credential so a remote attacker polling 6-char codes cannot hijack the TV token.
  const pollSecret = readTvPairPollSecret(req, code, null);
  const expectedSecretHash = typeof cfg.poll_secret_hash === 'string' ? cfg.poll_secret_hash : '';
  if (
    expectedSecretHash
    && (
      !pollSecret
      || pollSecret.length < 16
      || pollSecret.length > 128
      || !timingSafeHexEqual(sha256Hex(pollSecret), expectedSecretHash)
    )
  ) {
    return res.status(403).json({
      success: false,
      error: { code: 'INVALID_POLL_SECRET', message: 'Valid Pairing Poll Secret Is Required' },
    });
  }

  // Read venue's current credential version before burning the single-use code.
  const verState = await readDeviceCredentialVersion(getSupabase(), row.venue_id);
  if (verState.error) {
    return res.status(503).json({
      success: false,
      error: { code: 'CREDENTIAL_UNAVAILABLE', message: 'Unable To Issue Device Credential Right Now' },
    });
  }

  const issuedAt = resolveIssuedAtAfterRevocation(verState, row.device_id, Date.now());
  const issuedIso = new Date(issuedAt).toISOString();

  // Atomically burn the single-use pair_code with a CAS predicate on
  // config->>pair_code BEFORE minting/returning a credential so concurrent
  // poll requests can never race and mint two credentials from one code.
  const burnedCfg = { ...cfg };
  delete burnedCfg.pair_code;
  delete burnedCfg.poll_secret_hash;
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

  setTvPairSecretCookie(req, res, code, '', 0);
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
