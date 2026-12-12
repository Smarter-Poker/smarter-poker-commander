/**
 * WebPush (VAPID) Subscription Registry API
 * POST   /api/commander/notifications/push-subscribe - Register player or floor staff push subscription
 * DELETE /api/commander/notifications/push-subscribe - Unsubscribe an endpoint
 *
 * Auth:
 *  - `scope: 'floor_staff'` requires a valid authenticated staff session (`verifyStaffSession`).
 *  - `scope: 'waitlist'` verifies a real `waitlist_entry_id` UUID belonging to `venue_id` in `commander_waitlist`.
 *  Stores subscriptions under `commander_venue_settings.desk_customization.tc_config.push_subscriptions`
 *  (bounded to 500 entries per venue, deduplicated by SHA-256 endpoint hash).
 */
import crypto from 'crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { verifyStaffSession, verifyWaitlistSelfToken, getUser } from '../../../src/lib/commander/auth';
import { canRoleAccessRoute } from '../../../src/lib/commander/roleAccess';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isBrowserPushEndpoint } from '../../../src/lib/commander/pushEndpoint';
import { DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SUBSCRIPTIONS_PER_VENUE = 500;
// One waiting player needs one or two devices. Without a per-entry cap a
// single entry could fill the room's whole list.
const MAX_SUBSCRIPTIONS_PER_ENTRY = 3;

/**
 * Newest first. Keeps at most MAX_SUBSCRIPTIONS_PER_ENTRY per waitlist entry,
 * and when the room's list is full drops player (waitlist) subscriptions
 * before any floor-staff one, so players registering can never push the
 * floor's own alerts out.
 */
export function trimSubscriptions(subs) {
  const perEntry = new Map();
  const kept = [];
  for (const s of subs) {
    if (!s || typeof s !== 'object') continue;
    if (s.scope === 'waitlist' && s.waitlist_entry_id) {
      const n = (perEntry.get(s.waitlist_entry_id) || 0) + 1;
      perEntry.set(s.waitlist_entry_id, n);
      if (n > MAX_SUBSCRIPTIONS_PER_ENTRY) continue;
    }
    kept.push(s);
  }
  if (kept.length <= MAX_SUBSCRIPTIONS_PER_VENUE) return kept;
  const staff = kept.filter((s) => s.scope !== 'waitlist');
  const players = kept.filter((s) => s.scope === 'waitlist');
  const room = Math.max(0, MAX_SUBSCRIPTIONS_PER_VENUE - staff.length);
  const keepPlayers = new Set(players.slice(0, room));
  return kept.filter((s) => s.scope !== 'waitlist' || keepPlayers.has(s)).slice(0, MAX_SUBSCRIPTIONS_PER_VENUE);
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('notifications/push-subscribe');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function hashEndpoint(endpoint) {
  return crypto.createHash('sha256').update(String(endpoint || '')).digest('hex').slice(0, 24);
}


export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'POST' && req.method !== 'DELETE') {
      res.setHeader('Allow', ['POST', 'DELETE']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const scope = String(body.scope || 'waitlist').trim().toLowerCase();
    const rawVenueId = Number(body.venue_id);
    const subscription = body.subscription && typeof body.subscription === 'object' ? body.subscription : {};
    const endpoint = typeof subscription.endpoint === 'string'
      ? subscription.endpoint.trim()
      : (typeof body.endpoint === 'string' ? body.endpoint.trim() : '');

    // Route audit 2026-12-10 (CMD-G): any https address was stored and the
    // server later posted to it. Only a browser push service is accepted. An
    // unsubscribe (DELETE) only removes by hash, so it accepts any address.
    if (!endpoint || (req.method === 'POST' && !isBrowserPushEndpoint(endpoint))) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Browser Push Endpoint Is Required' },
      });
    }

    const supabase = getSupabase();
    let authorizedVenueId = null;
    let actorRole = 'player';
    let waitlistEntryId = null;
    let staffId = null;

    if (scope === 'floor_staff') {
      const verified = await verifyStaffSession(req);
      if (!verified?.staff?.venue_id) {
        timer.flush();
        return res.status(401).json({
          success: false,
          error: { code: 'AUTH_REQUIRED', message: 'Staff Session Required For Floor Push Alerts' },
        });
      }
      authorizedVenueId = Number(verified.staff.venue_id);
      actorRole = String(verified.staff.role || 'staff');
      if (!canRoleAccessRoute(actorRole, '/commander/floor-calls') && actorRole !== 'admin') {
        timer.flush();
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Floor Calls Access Is Required For Floor Push Alerts' },
        });
      }
      // Urgent floor call phone alerts (2026-12-11) go to the staff member on
      // shift, so a floor registration names who it belongs to.
      const rawStaffId = verified.staff.id ? String(verified.staff.id) : null;
      staffId = rawStaffId && UUID_RE.test(rawStaffId) ? rawStaffId : null;
    } else if (scope === 'waitlist') {
      const entryId = typeof body.waitlist_entry_id === 'string' ? body.waitlist_entry_id.trim() : '';
      if (!UUID_RE.test(entryId) || !Number.isInteger(rawVenueId) || rawVenueId <= 0) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: 'Valid Waitlist Entry ID And Venue ID Are Required' },
        });
      }
      const { data: entry, error: entryErr } = await supabase
        .from('commander_waitlist')
        .select('id, venue_id, status, player_id')
        .eq('id', entryId)
        .maybeSingle();

      if (entryErr) {
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DB_ERROR', message: 'Failed To Verify Waitlist Entry' },
        });
      }
      if (!entry || Number(entry.venue_id) !== rawVenueId) {
        timer.flush();
        return res.status(404).json({
          success: false,
          error: { code: 'NOT_FOUND', message: 'Waitlist Entry Not Found For Venue' },
        });
      }
      // 2026-12-08 (wave 2): knowing an entry id was the whole authorization,
      // and each call rewrites the room's settings document. Anyone holding
      // one entry id (their own, from joining the list) could register
      // endpoints until the room's floor-staff alerts were pushed out of the
      // list. The caller must now prove the entry is theirs: the capability
      // from the holder's status link (`k`), or a sign-in as the entry's
      // own account.
      let holdsEntry = verifyWaitlistSelfToken(entry.id, typeof body.k === 'string' ? body.k : '');
      if (!holdsEntry && entry.player_id && req.headers?.authorization) {
        const user = await getUser(req, res);
        holdsEntry = !!(user && String(user.id) === String(entry.player_id));
      }
      if (!holdsEntry) {
        timer.flush();
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Open Your Waitlist Link To Turn On Alerts For This Entry' },
        });
      }
      authorizedVenueId = rawVenueId;
      waitlistEntryId = entry.id;
    } else {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid Push Subscription Scope' },
      });
    }

    const { data: settingsRow, error: settingsErr } = await supabase
      .from('commander_venue_settings')
      .select('venue_id, desk_customization, updated_at')
      .eq('venue_id', authorizedVenueId)
      .maybeSingle();

    if (settingsErr) {
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Load Venue Push Registry' },
      });
    }

    const desk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? settingsRow.desk_customization
        : {};
    const tcConfig = desk.tc_config && typeof desk.tc_config === 'object' ? desk.tc_config : {};
    const existingSubs = Array.isArray(tcConfig.push_subscriptions) ? tcConfig.push_subscriptions : [];
    const endpointHash = hashEndpoint(endpoint);

    let nextSubs;
    if (req.method === 'DELETE') {
      nextSubs = existingSubs.filter((s) => s?.endpoint_hash !== endpointHash);
    } else {
      const keys = subscription.keys && typeof subscription.keys === 'object'
        ? {
            p256dh: typeof subscription.keys.p256dh === 'string' ? subscription.keys.p256dh.slice(0, 256) : '',
            auth: typeof subscription.keys.auth === 'string' ? subscription.keys.auth.slice(0, 128) : '',
          }
        : {};
      const record = {
        endpoint_hash: endpointHash,
        endpoint: endpoint.slice(0, 512),
        keys,
        scope,
        actor_role: actorRole,
        staff_id: staffId,
        waitlist_entry_id: waitlistEntryId,
        registered_at: new Date().toISOString(),
      };
      nextSubs = trimSubscriptions([record, ...existingSubs.filter((s) => s?.endpoint_hash !== endpointHash)]);
    }

    // 2026-12-10 (lane CMD-RPC): one key, patched under the row lock onto the
    // version read (the new value was computed from it; 409 when another save
    // landed in between). The rest of desk_customization is not rewritten.
    const deskSave = await patchDeskKeyIfUnchanged(supabase, {
      venueId: authorizedVenueId,
      readRow: settingsRow || null,
      path: ['tc_config', 'push_subscriptions'],
      value: nextSubs,
      updatedBy: null,
    });
    if (deskSave.conflict) {
      timer.flush();
      return res.status(409).json(DESK_CONFLICT_BODY);
    }
    const saveErr = deskSave.error || null;

    if (saveErr) {
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DB_ERROR', message: 'Failed To Persist Push Subscription' },
      });
    }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        subscribed: req.method === 'POST',
        endpoint_hash: endpointHash,
        scope,
        active_count: nextSubs.length,
      },
    });
  } catch (err) {
    reportApiError(err, req);
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
