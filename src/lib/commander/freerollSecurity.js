/**
 * Shared security & cross-venue authorization helpers for Free Rolls API routes.
 *
 * - Fail-closed same-operator sister-venue verification (mirrors coalition-alerts.js)
 * - Venue ownership validation for linked_tournament_id and parent_series_id
 * - Safe logo_url protocol allowlist (https:// or single-slash relative path only)
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSafeLogoUrl(raw) {
  if (raw === undefined || raw === null || raw === '') return true;
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (trimmed.length > 500) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeSafeLogoUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return isSafeLogoUrl(trimmed) ? trimmed : '';
}

/**
 * Verifies which candidate sister venue IDs share an active owner or active/trialing
 * subscription owner with `primaryVenueId`.
 *
 * Throws on Supabase read error so callers fail closed (503) rather than trusting
 * unverified cross-venue IDs.
 */
export async function verifySameOperatorSisterVenues(supabase, primaryVenueId, candidateIds = []) {
  const primary = parseInt(primaryVenueId, 10);
  if (!Number.isInteger(primary) || primary <= 0) {
    return { authorized: [], unauthorized: [] };
  }

  const others = Array.from(
    new Set(
      (Array.isArray(candidateIds) ? candidateIds : [])
        .map((v) => parseInt(v, 10))
        .filter((v) => Number.isInteger(v) && v > 0 && v !== primary)
    )
  ).slice(0, 19);

  if (others.length === 0) {
    return { authorized: [], unauthorized: [] };
  }

  const allVenueIds = [primary, ...others];
  const [staffRes, subRes] = await Promise.all([
    supabase
      .from('commander_staff')
      .select('venue_id, user_id, linked_user_id')
      .in('venue_id', allVenueIds)
      .eq('role', 'owner')
      .eq('is_active', true),
    supabase
      .from('commander_subscriptions')
      .select('venue_id, owner_id')
      .in('venue_id', allVenueIds)
      .in('status', ['active', 'trialing']),
  ]);

  if (staffRes.error) throw staffRes.error;
  if (subRes.error) throw subRes.error;

  const ownersByVenue = new Map();
  const addOwner = (vid, uid) => {
    if (!uid) return;
    const key = String(vid);
    if (!ownersByVenue.has(key)) ownersByVenue.set(key, new Set());
    ownersByVenue.get(key).add(String(uid));
  };

  for (const row of staffRes.data || []) {
    addOwner(row.venue_id, row.user_id);
    addOwner(row.venue_id, row.linked_user_id);
  }
  for (const row of subRes.data || []) {
    addOwner(row.venue_id, row.owner_id);
  }

  const primaryOwners = ownersByVenue.get(String(primary)) || new Set();
  const authorized = [];
  const unauthorized = [];

  for (const cid of others) {
    const candidateOwners = ownersByVenue.get(String(cid));
    const sharesOwner =
      candidateOwners && primaryOwners.size > 0 && [...candidateOwners].some((u) => primaryOwners.has(u));
    if (sharesOwner) {
      authorized.push(cid);
    } else {
      unauthorized.push(cid);
    }
  }

  return { authorized, unauthorized };
}

/**
 * Verifies optional foreign references (`linked_tournament_id` and `parent_series_id`)
 * belong strictly to `venueId`. Returns null if valid, or `{ status, code, message }`.
 */
export async function verifyVenueOwnedFreerollRefs(
  supabase,
  venueId,
  { linkedTournamentId = null, parentSeriesId = null } = {}
) {
  const numericVenueId = parseInt(venueId, 10);

  if (linkedTournamentId !== undefined && linkedTournamentId !== null && linkedTournamentId !== '') {
    if (typeof linkedTournamentId !== 'string' || !UUID_RE.test(linkedTournamentId)) {
      return { status: 400, code: 'VALIDATION_ERROR', message: 'Valid linked_tournament_id UUID Required' };
    }
    const { data: tourney, error: tErr } = await supabase
      .from('commander_tournaments')
      .select('id, venue_id')
      .eq('id', linkedTournamentId)
      .maybeSingle();
    if (tErr) throw tErr;
    if (!tourney) {
      return { status: 404, code: 'TOURNAMENT_NOT_FOUND', message: 'Linked Tournament Not Found' };
    }
    if (parseInt(tourney.venue_id, 10) !== numericVenueId) {
      return { status: 403, code: 'FORBIDDEN', message: 'Linked Tournament Does Not Belong To This Venue' };
    }
  }

  if (parentSeriesId !== undefined && parentSeriesId !== null && parentSeriesId !== '') {
    if (typeof parentSeriesId !== 'string' || !UUID_RE.test(parentSeriesId)) {
      return { status: 400, code: 'VALIDATION_ERROR', message: 'Valid parent_series_id UUID Required' };
    }
    const { data: parentFr, error: pErr } = await supabase
      .from('commander_freerolls')
      .select('id, venue_id')
      .eq('id', parentSeriesId)
      .maybeSingle();
    if (pErr) throw pErr;
    if (!parentFr) {
      return { status: 404, code: 'NOT_FOUND', message: 'Parent Series Freeroll Not Found' };
    }
    if (parseInt(parentFr.venue_id, 10) !== numericVenueId) {
      return { status: 403, code: 'FORBIDDEN', message: 'Parent Series Freeroll Does Not Belong To This Venue' };
    }
  }

  return null;
}

/**
 * Club voucher value is real comp money (claim_voucher credits commander_comp_balances).
 * Only comp staff may switch a freeroll to club_voucher with a value, or change that value,
 * matching the comp.issue rule in promotionRoles (owner, manager, dual rate).
 */
export const VOUCHER_CONFIG_ROLES = Object.freeze(['owner', 'manager', 'dualrate']);

export function voucherConfigNeedsCompRole(prevSettings, nextSettings) {
  const next = nextSettings || {};
  const nextValue = Number(next.double_qualifier_voucher_value) || 0;
  if (next.double_qualifier_policy !== 'club_voucher' || nextValue <= 0) return false;
  const prev = prevSettings || null;
  if (!prev) return true;
  const prevValue = Number(prev.double_qualifier_voucher_value) || 0;
  return prev.double_qualifier_policy !== 'club_voucher' || prevValue !== nextValue;
}

/**
 * Freeroll promo fund keys live in commander_jackpot_ledger beside the regulated
 * jackpot pools. A freeroll may not post into those pools or a progressive jackpot.
 */
const RESERVED_JACKPOT_POOL_KEYS = new Set(['primary_bbj', 'backup_bbj', 'high_hand_pool', 'splash_pot_pool']);
export function isReservedJackpotPoolKey(key) {
  const k = String(key || '').trim().toLowerCase();
  return RESERVED_JACKPOT_POOL_KEYS.has(k) || k.startsWith('progressive:');
}
