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

function normalizeStakes(stakes) {
  return String(stakes || '').replace(/\$/g, '').replace(/\s+/g, '').toLowerCase();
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

        // Group by normalized game type and stakes so "$1/$3" and "1/3" merge cleanly
        const waitlistMap = {};
        (entries || []).forEach(entry => {
          const key = `${String(entry.game_type || '').trim().toLowerCase()}|${normalizeStakes(entry.stakes)}`;
          if (!waitlistMap[key]) {
            waitlistMap[key] = {
              game_type: entry.game_type,
              stakes: entry.stakes,
              players: [],
              count: 0,
              estimated_wait: 0
            };
          }
          const group = waitlistMap[key];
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
        });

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
        const waitlists = await Promise.all(Object.values(waitlistMap || {}).map(async (wl) => ({
          ...wl,
          estimated_wait: estimateWaitMinutes(
            wl.count,
            await getMinutesPerPos(wl.game_type)
          ),
        })));

        const data = { waitlists };
        if (req.query.mobile_access === '1') {
          Object.assign(data, await mobileWaitlistAccess(getSupabase(), listedVenue, holdMinutes, waitlists));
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
