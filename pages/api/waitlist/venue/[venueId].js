/**
 * Commander Venue Waitlist API - GET /api/commander/waitlist/venue/:venueId [Public]
 * Get all waitlists at a venue
 * Reference: API_REFERENCE.md - Waitlist section
 */
import crypto from 'node:crypto';
import { hasPublicWaitlist, mobileWaitlistAccess, readPublicWaitlist } from '../../../../src/lib/commander/publicWaitlistAccess';
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { applyRateLimit, provenCallerKey } from '../../../../src/lib/apiRateLimit';
import { countedCaller } from '../../../../src/lib/requestPace/sharedAddressRoom.mjs';
import { PUBLIC_WAITLIST_LIMIT, PUBLIC_WAITLIST_ROOM_LIMIT } from '../../../../src/lib/requestPace/publicRoomBudget.mjs';
import { expireSeatCalls } from '../../../../src/lib/commander/waitlistTimeout';
import { expireRemoteHolds, loadRemoteHoldMinutes } from '../../../../src/lib/commander/remoteHold';
import { resolveFloorCaller } from '../../../../src/lib/commander/deviceCredential';
import { isSameVenue } from '../../../../src/lib/commander/venueScope';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { estimateWaitMinutes, venueMinutesPerPosition } from '../../../../src/lib/commander/waitEstimate';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { readRoomGameCatalog, roomGameKey, roomGameTitles } from '../../../../src/lib/commander/roomGameNames';

/** Stable, non-reversible list key for a waitlist entry. */
export function publicEntryKey(entryId) {
  return crypto.createHash('sha256').update(`waitlist-public:${entryId}`).digest('hex').slice(0, 16);
}

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('waitlist/venue/[venueId]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

const MAX_PUBLIC_WAITLIST_INFLIGHT = 256;
const _publicWaitlistInFlight = new Map();

function cloneWaitlistResponse(val) {
  if (!val || typeof val !== 'object') return val;
  if (typeof structuredClone === 'function') {
    try { return structuredClone(val); } catch { /* fall through */ }
  }
  return JSON.parse(JSON.stringify(val));
}

// Privacy-safe public alias - "First L." from a stored full name, else "Player".
// Never expose the raw player_name (last name) or player_id on the public list.
function publicAlias(name) {
  const n = (name || '').trim();
  if (!n) return 'Player';
  const parts = n.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0];
  const lastInitial = parts[parts.length - 1][0];
  return `${parts[0]} ${lastInitial.toUpperCase()}.`;
}

/**
 * The public waiting lists of a room: one per game, keyed the way the desk
 * keys its columns ("BIG_O $1/$3" and "BIG O 1/3" are one list, and a merged
 * game is one list), each with `title`, the room's own name for the game.
 * game_type and stakes stay as stored for callers that send them back.
 */
export function groupPublicWaitlist(entries, catalog = []) {
  const groups = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const key = roomGameKey(entry);
    if (!groups.has(key)) {
      groups.set(key, { game_type: entry.game_type, stakes: entry.stakes, title: '', players: [], count: 0, estimated_wait: 0 });
    }
    const group = groups.get(key);
    group.players.push({
      // Never the real entry id: /waitlist/[id]/self-action and /waitlist/checkin
      // act on whoever knows it, so a public feed must not hand it out.
      // A one-way key keeps list rendering stable.
      id: publicEntryKey(entry.id),
      position: group.players.length + 1,
      alias: publicAlias(entry.player_name),
      status: entry.status,
      signup_method: entry.signup_method,
      call_count: entry.call_count,
      created_at: entry.created_at
    });
    group.count++;
  }
  const titles = roomGameTitles([...groups.values()], catalog);
  for (const [key, group] of groups) group.title = titles.get(key) || '';
  return [...groups.values()];
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    // Every screen of a card room and the players on its Wi-Fi read this
    // board from one address (src/lib/requestPace/publicRoomBudget.mjs).
    const counted = countedCaller(req, { limit: PUBLIC_WAITLIST_LIMIT, roomLimit: PUBLIC_WAITLIST_ROOM_LIMIT }, provenCallerKey(req));
    if (!applyRateLimit(counted.request, res, counted.limit)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET Allowed' }
      });
    }

    const { venueId } = req.query;

    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' }
      });
    }

    try {
      let callerOwnsRoom = false;
      if (req.headers && (req.headers['x-staff-session'] || req.headers['x-device-credential'])) {
        const caller = await resolveFloorCaller(req, getSupabase());
        callerOwnsRoom = (caller.kind === 'staff' || caller.kind === 'device')
          && isSameVenue(caller, { venue_id: venueId });
      }

      const computeWaitlistOutcome = async () => {
        // A hidden (unlisted) room has no public waiting list: internal test rooms
        // must never surface to players (2026-12-07 sweep).
        const { data: listedVenue, error: venueErr } = await getSupabase()
          .from('poker_venues')
          .select('id, is_active, is_suppressed, canonical_venue_id, commander_enabled')
          .eq('id', venueId)
          .eq('is_active', true)
          .maybeSingle();
        if (venueErr) throw venueErr;
        if (!hasPublicWaitlist(listedVenue)) {
          return {
            status: 404,
            body: { success: false, error: { code: 'NOT_FOUND', message: 'Venue Not Found' } },
          };
        }

        let holdMinutes;
        if (callerOwnsRoom) {
          await expireSeatCalls(getSupabase(), venueId);
          ({ holdMinutes } = await expireRemoteHolds(getSupabase(), venueId));
        } else {
          try {
            holdMinutes = await loadRemoteHoldMinutes(getSupabase(), venueId);
          } catch {
            holdMinutes = undefined; // the default hold length applies
          }
        }

        // Today's visible waiting/called entries, ordered by the floor queue.
        const { data: entries, error } = await readPublicWaitlist(getSupabase(), venueId, holdMinutes, { includePlayers: true });

        if (error) {
          console.warn('Commander venue waitlist query error:', error);
          return {
            status: 500,
            body: {
              success: false,
              error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Waitlist' },
            },
          };
        }

        const gameCatalog = await readRoomGameCatalog(getSupabase(), venueId);
        const waitlistGroups = groupPublicWaitlist(entries, gameCatalog);

        // Deduplicate venueMinutesPerPosition across stakes sharing the same gameType
        const paceByGameType = new Map();
        const getMinutesPerPos = (rawGameType) => {
          const gtKey = String(rawGameType || '').trim().toUpperCase();
          let promise = paceByGameType.get(gtKey);
          if (!promise) {
            promise = venueMinutesPerPosition(getSupabase(), venueId, { gameType: rawGameType });
            paceByGameType.set(gtKey, promise);
          }
          return promise;
        };

        // Calculate estimated wait for each waitlist
        // Estimate from this room's own seating pace for each game (see
        // src/lib/commander/waitEstimate.js), not a fixed fifteen minutes.
        const waitlists = await Promise.all(waitlistGroups.map(async (wl) => ({
          ...wl,
          estimated_wait: estimateWaitMinutes(
            wl.count,
            await getMinutesPerPos(wl.game_type)
          ),
        })));

        const data = { waitlists };
        if (req.query.mobile_access === '1') {
          Object.assign(data, await mobileWaitlistAccess(getSupabase(), listedVenue, holdMinutes, waitlists));
          // The join picker names each game the way the room does.
          const mobileTitles = roomGameTitles(data.mobile_games, gameCatalog);
          data.mobile_games = (data.mobile_games || []).map(game => ({ ...game, title: mobileTitles.get(roomGameKey(game)) || '' }));
        }
        return {
          status: 200,
          body: { success: true, data },
        };
      };

      let outcome;
      if (callerOwnsRoom) {
        outcome = await computeWaitlistOutcome();
      } else {
        const flightKey = `${String(venueId)}|${req.query.mobile_access === '1' ? '1' : '0'}`;
        let pending = _publicWaitlistInFlight.get(flightKey);
        if (!pending) {
          if (_publicWaitlistInFlight.size >= MAX_PUBLIC_WAITLIST_INFLIGHT) {
            const oldestKey = _publicWaitlistInFlight.keys().next().value;
            if (oldestKey !== undefined) _publicWaitlistInFlight.delete(oldestKey);
          }
          pending = (async () => {
            try {
              return await computeWaitlistOutcome();
            } finally {
              if (_publicWaitlistInFlight.get(flightKey) === pending) {
                _publicWaitlistInFlight.delete(flightKey);
              }
            }
          })();
          _publicWaitlistInFlight.set(flightKey, pending);
        }
        outcome = cloneWaitlistResponse(await pending);
      }

      return res.status(outcome.status).json(outcome.body);
    } catch (error) {
      console.warn('Commander venue waitlist API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
