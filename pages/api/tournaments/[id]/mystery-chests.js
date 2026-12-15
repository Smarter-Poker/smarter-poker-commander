// Read-only tournament clock feed + authenticated actions. The database owns
// the current draw, prize inventory, table match and one-time settlement.
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { guardStaff } from '../../../../src/lib/commander/auth';
import { denyNonDirector, isTournamentDirector } from '../../../../src/lib/commander/tournamentRoles';
import { denyCrossVenue } from '../../../../src/lib/commander/venueScope';
import { checkDeviceCredential, DEVICE_CREDENTIAL_HEADER } from '../../../../src/lib/commander/deviceCredential';
import { publicAlias } from '../../../../src/lib/commander/publicAlias';
import { normalizeChestTheme } from '../../../../src/lib/commander/mysteryChestThemes';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';

let client;
function getSupabase() {
  if (!client) {
    client = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co',
      requireServiceRoleKey('tournaments/[id]/mystery-chests')
    );
  }
  return client;
}

const uuid = (v) => typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v);
const validPick = (v) => Number.isInteger(v) && v >= 0 && v < 3;

const errors = {
  DRAW_CHANGED: [409, 'The Draw Has Changed. Check The Current Chests.'],
  PAUSED: [409, 'The Tournament Director Has Paused This Draw.'],
  ALREADY_REVEALED: [409, 'This Prize Has Already Been Revealed.'],
  NOT_REVEALED: [409, 'Choose A Chest Before Moving On.'],
  WRONG_TABLE: [403, 'Choose On The Winning Table Or The Tournament Director Tablet.'],
  MYSTERY_POOL_EMPTY: [409, 'No Mystery Prizes Remain. Contact The Tournament Director.'],
  WINNER_UNAVAILABLE: [409, 'The Winner Could Not Be Confirmed. Contact The Tournament Director.'],
  CONFLICT: [409, 'The Draw Has Changed. Check The Current Chests.'],
  NOT_FOUND: [404, 'Tournament Not Found'],
  INVALID_ACTION: [400, 'Invalid Chest Action'],
  INVALID_PICK: [400, 'Choose One Of The Three Chests.'],
  UNAVAILABLE: [503, 'Could Not Confirm The Draw. Check The Current Chests.'],
};
function reject(res, code) {
  const safeCode = Object.hasOwn(errors, code) ? code : 'UNAVAILABLE';
  const [status, message] = errors[safeCode];
  return res.status(status).json({ success: false, error: { code: safeCode, message } });
}

// A PIN-only dealer console has no paired credential. Require the signed
// dealer to be the current rotation at this table, matched by ID, never name.
async function atTable(db, staff, table) {
  if (staff.role !== 'dealer' || !staff.id || !table) return false;
  const { data: rotation, error } = await db.from('commander_dealer_rotations')
    .select('dealer_id').eq('venue_id', staff.venue_id).eq('table_number', table)
    .is('ended_at', null).order('started_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  if (!rotation?.dealer_id) return false;
  const { data: dealer, error: lookupError } = await db.from('commander_dealers')
    .select('employee_id, user_id').eq('venue_id', staff.venue_id)
    .eq('id', rotation.dealer_id).eq('is_active', true).maybeSingle();
  if (lookupError) throw lookupError;
  if (dealer?.employee_id) return String(dealer.employee_id) === String(staff.id);
  return Boolean(dealer?.user_id && [staff.linked_user_id, staff.user_id].includes(dealer.user_id));
}

// Many tablets can share one NAT. Keep the display budget separate from
// writes and share concurrent public reads only for as long as they run.
const reads = new Map();
function status(id) {
  if (!reads.has(id)) {
    const request = Promise.resolve(getSupabase().rpc('commander_mystery_chests', {
      p_tournament_id: id, p_action: 'status',
    })).finally(() => {
      if (reads.get(id) === request) reads.delete(id);
    });
    reads.set(id, request);
  }
  return reads.get(id);
}

async function loadTheme(id) {
  // Bound the optional lookup below one active poll, including any transport
  // retry delay. Only the style request can be aborted, never the award.
  const controller = new AbortController();
  let timer;
  try {
    const query = getSupabase().from('commander_tournaments')
      .select('theme:settings->>mystery_chest_theme').eq('id', id)
      .abortSignal(controller.signal).maybeSingle();
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Mystery chest theme lookup timed out'));
      }, 500);
    });
    const { data, error } = await Promise.race([query, deadline]);
    if (error) throw error;
    return normalizeChestTheme(data?.theme);
  } finally {
    clearTimeout(timer);
  }
}

// Prewarm before the first draw, then recheck as each new draw arrives.
// Only the public style is cached. Every poll still gets a fresh draw.
const themes = new Map();
function displayTheme(id, drawId, req) {
  const now = Date.now();
  const cached = themes.get(id);
  if (cached && cached.drawId === drawId && cached.until > now) return cached.request;

  const entry = { drawId, until: now + 2000 };
  entry.request = loadTheme(id).catch(error => {
    // Keep the last known style on the screen if this optional read fails.
    // Never hide a live pick or a confirmed award because of the artwork.
    if (themes.get(id) === entry) themes.delete(id);
    reportApiError(error, req);
    return undefined;
  });
  if (!cached && themes.size >= 256) themes.delete(themes.keys().next().value);
  themes.set(id, entry);
  return entry.request;
}

// Treat a partial reveal as closed. Never forward raw server fields such as
// winner IDs, actor, draw history or the values behind unopened chests.
function displayState({ currency, pending, draw }) {
  const state = { currency, pending, draw: null };
  if (!draw) return state;
  const revealed = validPick(draw.selected) && Array.isArray(draw.prizes) && draw.prizes.length === 3 &&
    draw.prizes.every((amount) => amount === null || Number.isFinite(amount)) &&
    Number.isFinite(draw.prizes[draw.selected]);
  state.draw = {
    id: draw.id, playerName: publicAlias(draw.playerName), tableNumber: draw.tableNumber,
    remaining: draw.remaining, paused: draw.paused === true,
    selected: revealed ? draw.selected : null,
    prizes: revealed ? draw.prizes : null,
    expiresAt: revealed ? draw.expiresAt : null,
  };
  return state;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' } });
  }
  const read = req.method === 'GET';
  // Active reveals poll every 950 ms. Allow 80 displays sharing the same
  // public IP with headroom for reconnects, independent of the write limit.
  const limit = read ? { max: 1000, windowMs: 10000, scope: ':display' } : LIMITS.write;
  if (!applyRateLimit(req, res, limit)) return;
  const id = req.query?.id;
  if (!uuid(id)) return reject(res, 'NOT_FOUND');

  try {
    let result;
    let theme;
    if (read) {
      result = await status(id);
    } else {
      const { action, draw_id: drawId, pick, table_number: table = null } = req.body || {};
      if (!['pick', 'pause', 'resume', 'next'].includes(action)) return reject(res, 'INVALID_ACTION');
      if (!uuid(drawId)) return reject(res, 'DRAW_CHANGED');
      if (action === 'pick' && !validPick(pick)) return reject(res, 'INVALID_PICK');
      if (table !== null && (!Number.isSafeInteger(table) || table < 1 || table > 2147483647)) {
        return reject(res, 'WRONG_TABLE');
      }

      // Tablet bindings take precedence even when a shared iPad retains the
      // session of the manager who paired it. Revocation must fail closed.
      const token = req.headers?.[DEVICE_CREDENTIAL_HEADER];
      let caller;
      let actor;
      if (token !== undefined) {
        const { device, error } = await checkDeviceCredential(token, getSupabase);
        if (error) return res.status(error.status || 401).json({ success: false, error });
        if (device.kind !== 'tablet' || action !== 'pick' || device.table_number !== table) {
          return reject(res, 'WRONG_TABLE');
        }
        caller = device;
        actor = 'tablet:' + device.pairing_id;
      } else {
        const staff = await guardStaff(req, res);
        if (!staff) return;
        if (action === 'pick' && !isTournamentDirector(staff)) {
          if (!await atTable(getSupabase(), staff, table)) return reject(res, 'WRONG_TABLE');
        } else if (denyNonDirector(res, staff)) return;
        caller = staff;
        actor = 'staff:' + staff.id;
      }

      const db = getSupabase();
      const { data: tournament, error } = await db.from('commander_tournaments')
        .select('id, venue_id, theme:settings->>mystery_chest_theme').eq('id', id).maybeSingle();
      if (error) throw error;
      if (!tournament) return reject(res, 'NOT_FOUND');
      if (denyCrossVenue(res, caller, tournament, 'Tournament')) return;
      theme = normalizeChestTheme(tournament.theme);
      // applyRateLimit attached the venue push hook. A paired tablet may
      // have no staff header, so supply the verified room for that broadcast.
      req.body.venue_id = tournament.venue_id;
      try {
        result = await db.rpc('commander_mystery_chests', {
          p_tournament_id: id, p_action: action, p_draw_id: drawId,
          p_pick: action === 'pick' ? pick : null, p_table_number: table, p_actor: actor,
        });
      } finally {
        // A fresh read after a pick (including a lost reply) must not join a
        // read issued before the pick. The older read may still be in flight.
        reads.delete(id);
        themes.delete(id);
      }
    }
    if (result.error) throw result.error;
    if (!result.data) return reject(res, 'UNAVAILABLE');
    if (result.data.error) return reject(res, result.data.error);
    const data = displayState(result.data);
    if (read) theme = await displayTheme(id, data.draw?.id, req);
    if (theme) data.theme = theme;
    return res.status(200).json({ success: true, data });
  } catch (error) {
    reportApiError(error, req);
    return reject(res, 'UNAVAILABLE');
  }
}
