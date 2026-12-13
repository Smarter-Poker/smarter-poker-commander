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
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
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
  signDeviceCredential,
  parseDeviceCredential,
  readDeviceCredentialVersion,
} from '../../../src/lib/commander/deviceCredential';
import {
  TV_ROTATIONS,
  normalizeOverscanPct,
  normalizeTvRotation,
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
    : (SCREEN_TO_PATH[effectiveScreen] || '/commander/displays/waitlist');

  const params = new URLSearchParams();
  if (display.device_id) params.set('device_id', String(display.device_id));
  if (display.venue_id) params.set('venue_id', String(display.venue_id));
  if (effectiveScreen === 'high_hand') params.set('screen', 'high_hand');
  if (effectiveScreen === 'clock' && !display.clock_tournament_id) params.set('layout', 'clock');
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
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

export function extractClientIp(req) {
  const xff = req?.headers?.['x-forwarded-for'];
  let raw = '';
  if (typeof xff === 'string' && xff.trim()) {
    raw = xff.split(',')[0].trim();
  } else if (Array.isArray(xff) && xff.length > 0) {
    raw = String(xff[0]).split(',')[0].trim();
  } else if (typeof req?.headers?.['x-real-ip'] === 'string' && req.headers['x-real-ip'].trim()) {
    raw = req.headers['x-real-ip'].trim();
  } else if (typeof req?.socket?.remoteAddress === 'string') {
    raw = req.socket.remoteAddress.trim();
  }
  return raw.replace(/^::ffff:/i, '').toLowerCase();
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
  if (screen === 'clock' && !tournamentId) params.set('layout', 'clock');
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
    if (pairingId) baseCfg.pairing_id = pairingId;
    if (rotationDeg !== undefined) {
      baseCfg.rotation_deg = normalizeTvRotation(rotationDeg);
      if (rotationDeg === 90 || rotationDeg === 270) baseCfg.orientation = 'portrait';
    }
    if (overscanPct !== undefined) {
      baseCfg.overscan_pct = normalizeOverscanPct(overscanPct);
    }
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
    return { display: updated, created: false };
  }

  const nextCfg = {};
  if (pairingId) nextCfg.pairing_id = pairingId;
  if (rotationDeg !== undefined) {
    nextCfg.rotation_deg = normalizeTvRotation(rotationDeg);
    if (rotationDeg === 90 || rotationDeg === 270) nextCfg.orientation = 'portrait';
  }
  if (overscanPct !== undefined) {
    nextCfg.overscan_pct = normalizeOverscanPct(overscanPct);
  }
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

    if (!matchesVenueLink && !matchesSameNetwork) continue;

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
    if (venueRow?.id) verifiedVenueId = venueRow.id;
  }

  const ua = typeof req?.headers?.['user-agent'] === 'string' ? req.headers['user-agent'] : '';
  const tvBrand = typeof body.tv_label === 'string' && body.tv_label.trim()
    ? body.tv_label.trim().slice(0, 60)
    : detectTvBrandFromUA(ua);
  const screenResolution = sanitizeScreenResolution(body.screen_resolution);
  const orientation = sanitizePairOrientation(body.orientation);
  const networkHash = computeNetworkHash(req);

  const pollSecret = crypto.randomBytes(32).toString('base64url');
  const secretHash = sha256Hex(pollSecret);

  await cleanupExpiredBeacons(supabase, nowMs);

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

async function handleClaim(req, res, body, prevalidated = null) {
  let staff = prevalidated?.staff || null;
  let venueId = prevalidated?.venueId || null;
  let code = prevalidated?.code || null;
  let pending = prevalidated?.pending || null;
  let cfg = prevalidated?.cfg || null;
  const supabase = getSupabase();
  const nowMs = prevalidated?.nowMs || Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!prevalidated) {
    staff = await guardStaff(req, res);
    if (!staff) return;

    const staffVenueId = staff && staff !== true ? staff.venue_id : null;
    venueId = body.venue_id || staffVenueId;
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Display')) return;
    if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Pairing A Display')) return;

    code = normalizeBeaconPairCode(body.code || body.pair_code);
    if (!code) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_CODE', message: 'Enter The 6-Character Pairing Code Shown On The TV Screen' },
      });
    }

    const rowDeviceId = pendingDeviceId(code);
    const { data: pendingRow, error: readErr } = await supabase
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

    pending = pendingRow;
    cfg = pending?.config && typeof pending.config === 'object' ? pending.config : null;
    const expMs = cfg?.expires_at ? Date.parse(cfg.expires_at) : 0;
    if (!pending || !cfg || cfg.claimed === true || !Number.isFinite(expMs) || expMs <= nowMs) {
      return res.status(404).json({
        success: false,
        error: { code: 'CODE_NOT_FOUND', message: 'TV Pairing Code Not Found Or Expired. Check The Code On The TV And Try Again.' },
      });
    }
  }

  let rotationDeg;
  if (body.rotation_deg !== undefined && body.rotation_deg !== null && body.rotation_deg !== '') {
    const rotNum = Number(body.rotation_deg);
    if (!TV_ROTATIONS.includes(rotNum)) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Rotation Must Be 0, 90, Or 270 Degrees' },
      });
    }
    rotationDeg = rotNum;
  }
  const overscanPct = body.overscan_pct !== undefined && body.overscan_pct !== null && body.overscan_pct !== ''
    ? normalizeOverscanPct(body.overscan_pct)
    : undefined;

  const revState = await readDeviceCredentialVersion(supabase, venueId);
  if (revState.error) {
    return res.status(503).json({
      success: false,
      error: { code: 'DEVICE_CHECK_UNAVAILABLE', message: 'Could Not Pair This TV Right Now - Try Again' },
    });
  }

  const customId = validateSafeCustomDeviceId(body.device_id);
  if (customId === false) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Invalid Device ID Format' },
    });
  }
  const targetDeviceId = customId || `tv-${venueId}-${crypto.randomBytes(3).toString('hex')}`;

  let token;
  let parsed;
  try {
    token = signDeviceCredential({
      kind: 'tv',
      venue_id: venueId,
      device_id: targetDeviceId,
      version: revState.version,
      issued_at: nowMs,
    });
    parsed = parseDeviceCredential(token, nowMs);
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
    orientation: rotationDeg === 90 || rotationDeg === 270 ? 'portrait' : (cfg.orientation || 'landscape'),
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
    rotationDeg,
    overscanPct,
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

  // Store the one-time handoff on the pending beacon for the TV's next poll.
  const claimExpiresAt = new Date(nowMs + TV_CLAIM_PICKUP_TTL_MS).toISOString();
  const { error: claimUpdErr } = await supabase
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
    .eq('id', pending.id);

  if (claimUpdErr) {
    console.warn('[displays/pair] claim handoff update error:', claimUpdErr.message || claimUpdErr);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Display Saved, But TV Handoff Could Not Be Written' },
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

  return res.status(200).json({
    success: true,
    data: {
      paired: true,
      code,
      pair_code: code,
      formatted_code: formatPairCode(code),
      device_id: display.device_id,
      display,
      redirect_url: redirectUrl,
    },
  });
}

async function handleUnifiedClaim(req, res, body) {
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

  const code = normalizeBeaconPairCode(body.code || body.pair_code);
  if (!code) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_CODE', message: 'Enter The 6-Character Pairing Code Shown On The TV' },
    });
  }

  const supabase = getSupabase();
  const nowMs = Date.now();
  const rowDeviceId = pendingDeviceId(code);

  const { data: pending, error: readErr } = await supabase
    .from('commander_table_displays')
    .select('id, device_id, device_name, device_type, config')
    .eq('device_id', rowDeviceId)
    .eq('device_type', TV_PENDING_DEVICE_TYPE)
    .is('venue_id', null)
    .maybeSingle();

  if (readErr) {
    console.warn('[displays/pair] unified claim lookup error:', readErr.message || readErr);
    return res.status(500).json({
      success: false,
      error: { code: 'SERVER_ERROR', message: 'Could Not Look Up Pairing Code' },
    });
  }

  const cfg = pending?.config && typeof pending.config === 'object' ? pending.config : null;
  const expMs = cfg?.expires_at ? Date.parse(cfg.expires_at) : 0;
  if (pending && cfg && cfg.claimed !== true && Number.isFinite(expMs) && expMs > nowMs) {
    return await handleClaim(req, res, body, { staff, venueId, code, pending, cfg, nowMs });
  }

  return await handleClaimPost(req, res, staff);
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

  let token;
  let parsed;
  try {
    token = signDeviceCredential({
      kind: 'tv',
      venue_id: venueId,
      device_id: display.device_id,
      version: revState.version,
      issued_at: nowMs,
    });
    parsed = parseDeviceCredential(token, nowMs);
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

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'GET') {
      if (req.query.code !== undefined || req.query.device_id !== undefined) {
        if (!applyRateLimit(req, res, LIMITS.auth)) return;
        return await handlePollGet(req, res);
      }
      if (!applyRateLimit(req, res, LIMITS.read)) return;
      return await handleDiscover(req, res);
    }

    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const action = String(body.action || '').trim().toLowerCase();
      if (action && action !== 'claim') {
        // Poll runs every 3s on a waiting TV, so use read limit for poll and write limit for mutations.
        if (!applyRateLimit(req, res, action === 'poll' ? LIMITS.read : LIMITS.write)) return;

        if (action === 'announce') return await handleAnnounce(req, res, body);
        if (action === 'poll') return await handlePoll(req, res, body);
        if (action === 'create_invite') return await handleCreateInvite(req, res, body);
        if (action === 'redeem_invite') return await handleRedeemInvite(req, res, body);

        return res.status(400).json({
          success: false,
          error: { code: 'UNKNOWN_ACTION', message: 'Unsupported TV Pairing Action' },
        });
      }

      if (!applyRateLimit(req, res, LIMITS.write)) return;
      return await handleUnifiedClaim(req, res, body);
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
    return res.status(200).json({
      success: true,
      data: {
        paired: true,
        code,
        formatted_code: formatPairCode(code),
        display: updated,
        pair_code: code,
        device_id: rawDeviceId,
        redirect_url: buildPairedTargetUrl(updated),
      },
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
  return res.status(201).json({
    success: true,
    data: {
      paired: true,
      code,
      formatted_code: formatPairCode(code),
      display: created,
      pair_code: code,
      device_id: rawDeviceId,
      redirect_url: buildPairedTargetUrl(created),
    },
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
