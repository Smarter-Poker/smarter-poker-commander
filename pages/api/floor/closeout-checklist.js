/**
 * Close Day checklist: everything still open before the room closes (2026-12-11).
 * GET /api/commander/floor/closeout-checklist?venue_id=...
 *
 * Read-only. One list: tables still open (and their games), running time
 * sessions, the waitlist, unresolved floor calls, held seats, must-move games
 * and paired tablets online. Tables, sessions and the waitlist are blocking:
 * they are exactly what POST /api/commander/close-day refuses
 * (src/lib/commander/roomClear.js). The others are shown so the floor can
 * clear them and never stop the close.
 *
 * Auth: the roles that read Close Day status (CASHIER_VIEW_ROLES), own venue only.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { OPEN_TABLE_STATUSES, LIVE_SESSION_STATUSES, LIVE_WAITLIST_STATUSES, LIVE_DRAWER_STATUSES } from '../../../src/lib/commander/roomClear';
import { buildCloseoutChecklist, LIVE_GAME_STATUSES, OPEN_CALL_STATUSES } from '../../../src/lib/commander/floorRecords';
import {
  readDeviceRevocationState,
  isDeviceCredentialRevoked,
  parseHeartbeatDeviceId,
  DEVICE_CREDENTIAL_TTL_MS,
} from '../../../src/lib/commander/deviceCredential';
import { isInternalPairingRow } from '../../../src/lib/commander/tvPairing';

// Legacy Wave 1 paired heartbeat format (pre-pairingId): paired-<venue>-table-<n>-v<r>-<issuedAt>
const LEGACY_PAIRED_TABLET_RE = /^paired-[^-]+-table-(\d+)-v(\d+)-(\d+)$/;
const TABLET_HEARTBEAT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('floor/closeout-checklist');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const READ_LIMIT = 500;

async function read(label, unavailable, factory) {
  try {
    const { data, error } = await factory();
    if (error) {
      console.error('[floor/closeout-checklist] read failed', { source: label, message: error.message });
      unavailable.push(label);
      return [];
    }
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.error('[floor/closeout-checklist] read threw', { source: label, message: err?.message });
    unavailable.push(label);
    return [];
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'The Close Day Checklist')) return;
    const venueId = req.query?.venue_id || staff.venue_id;
    if (!venueId) return res.status(400).json({ success: false, error: 'Venue ID Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const sb = getSupabase();
    const unavailable = [];
    const now = Date.now();
    const [allTables, games, sessions, waitlist, floorCalls, rawTablets, credVersion, drawers] = await Promise.all([
      read('open_tables', unavailable, () => sb.from('commander_tables')
        .select('id, table_number, status, mode, game_type, stakes, features')
        .eq('venue_id', venueId).limit(READ_LIMIT)),
      read('must_move', unavailable, () => sb.from('commander_games')
        .select('id, table_id, game_type, stakes, status, is_must_move')
        .eq('venue_id', venueId).in('status', LIVE_GAME_STATUSES).limit(READ_LIMIT)),
      read('timed_sessions', unavailable, () => sb.from('commander_table_sessions')
        .select('id, table_number, seat_number, player_name, status')
        .eq('venue_id', venueId).in('status', LIVE_SESSION_STATUSES).limit(READ_LIMIT)),
      read('waitlist', unavailable, () => sb.from('commander_waitlist')
        .select('id')
        .eq('venue_id', venueId).in('status', LIVE_WAITLIST_STATUSES).limit(READ_LIMIT)),
      read('floor_calls', unavailable, () => sb.from('commander_floor_calls')
        .select('id, table_number, reason, status')
        .eq('venue_id', venueId).in('status', OPEN_CALL_STATUSES).limit(READ_LIMIT)),
      read('tablets_online', unavailable, () => sb.from('commander_table_displays')
        .select('device_id, device_name, last_heartbeat, config')
        .eq('venue_id', venueId).eq('device_type', 'tablet').limit(READ_LIMIT)),
      readDeviceRevocationState(sb, venueId, now).catch(() => ({ error: new Error('unavailable') })),
      read('cashier_drawers', unavailable, () => sb.from('commander_cashier_drawers')
        .select('id, staff_name, status')
        .eq('venue_id', venueId).in('status', LIVE_DRAWER_STATUSES).limit(READ_LIMIT)),
    ]);

    if (unavailable.includes('open_tables') && !unavailable.includes('held_seats')) {
      unavailable.push('held_seats');
    }

    // Revoked, pending, or expired paired tablets (room-wide version bump, per-table revoke,
    // single-device revoke, unredeemed pairing sheet, credential expiry, or >14d stale heartbeat)
    // must never show as "Paired Tablets Online".
    const hasRevocationState = Boolean(credVersion && !credVersion.error);
    const tablets = rawTablets.filter((d) => {
      if (isInternalPairingRow(d)) return false;
      if (d?.last_heartbeat) {
        const hbMs = Date.parse(d.last_heartbeat);
        if (!Number.isFinite(hbMs) || now - hbMs > TABLET_HEARTBEAT_TTL_MS) return false;
      } else {
        return false;
      }
      const hb = parseHeartbeatDeviceId(d?.device_id);
      if (hb) {
        if (hb.issued_at <= 0 || now - hb.issued_at >= DEVICE_CREDENTIAL_TTL_MS) return false;
        if (hasRevocationState) {
          const credLike = {
            kind: 'tablet',
            venue_id: String(venueId),
            table_number: hb.table_number,
            version: hb.version,
            issued_at: hb.issued_at,
            pairing_id: hb.pairing_id,
          };
          if (isDeviceCredentialRevoked(credLike, credVersion, now).revoked) return false;
        }
        return true;
      }
      const legacy = LEGACY_PAIRED_TABLET_RE.exec(String(d?.device_id || ''));
      if (legacy) {
        const tableNum = Number(legacy[1]);
        const version = Number(legacy[2]);
        const issuedAt = Number(legacy[3]);
        if (issuedAt <= 0 || now - issuedAt >= DEVICE_CREDENTIAL_TTL_MS) return false;
        if (hasRevocationState) {
          const credLike = {
            kind: 'tablet',
            venue_id: String(venueId),
            table_number: tableNum,
            version,
            issued_at: issuedAt,
            pairing_id: null,
          };
          if (isDeviceCredentialRevoked(credLike, credVersion, now).revoked) return false;
        }
        return true;
      }
      return true;
    });

    // The same rule as roomClear: an inactive table is not an open table.
    const liveTables = allTables.filter((t) => OPEN_TABLE_STATUSES.includes(t.status) && t.mode !== 'inactive');
    const checklist = buildCloseoutChecklist({
      openTables: liveTables,
      sessions,
      waitlist,
      floorCalls,
      drawers,
      heldTables: allTables,
      mustMoveGames: games.filter((g) => g.is_must_move === true),
      tablets,
      unavailable,
    }, now);
    return res.status(200).json({
      success: true,
      data: { ...checklist, unavailable, checked_at: new Date().toISOString() },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[floor/closeout-checklist] error:', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Could Not Load The Close Day Checklist' });
  }
}
