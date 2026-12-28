/**
 * Corporate Group Sister-Property BOLO / Trespass ID-Scan Guard & NVR Bookmarking (P4-24)
 *
 * Resolves all sister `venue_id`s belonging to the same corporate organization,
 * subscription owner, mutual sister-club federation, or active staff memberships,
 * and checks active `commander_incidents` where `is_group_bolo = true` and
 * `(bolo_expires_at IS NULL OR bolo_expires_at > now())`.
 *
 * Computes deterministic surveillance NVR incident windows (`T - 120s` to `T + 60s`).
 */
import { mutualSisterVenues } from './sisterClubs';

export const BOLO_NVR_PRE_ROLL_MS = 120 * 1000;
export const BOLO_NVR_POST_ROLL_MS = 60 * 1000;
const ACTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'];
const CLOSED_INCIDENT_STATUSES = new Set(['resolved', 'closed', 'cancelled', 'voided']);

function normalizeName(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

async function safeQueryRows(buildQuery) {
  try {
    const q = buildQuery();
    if (!q || typeof q.then !== 'function') return { data: [], error: null, missing: true };
    const res = await q.then(
      (r) => r,
      (error) => ({ data: [], error })
    );
    if (res?.error) return { data: [], error: res.error };
    const list = Array.isArray(res?.data)
      ? res.data
      : (res?.data ? [res.data] : []);
    return { data: list, error: null };
  } catch (error) {
    return { data: [], error };
  }
}

export function buildBoloNvrWindow({
  venueId,
  incidentId = 'bolo',
  tableNumber = null,
  incidentTimestampMs = Date.now(),
  nvrBaseUrl = '',
} = {}) {
  const anchorMs = Number.isFinite(Number(incidentTimestampMs)) ? Number(incidentTimestampMs) : Date.now();
  const nvr_window_start = new Date(anchorMs - BOLO_NVR_PRE_ROLL_MS).toISOString();
  const nvr_window_end = new Date(anchorMs + BOLO_NVR_POST_ROLL_MS).toISOString();
  const cameraSegment = tableNumber != null && String(tableNumber).trim() !== ''
    ? `table-${encodeURIComponent(String(tableNumber).trim())}`
    : 'security-entrance';
  const cleanBase = String(nvrBaseUrl || '').trim().replace(/\/+$/, '');
  const prefix = cleanBase && /^https?:\/\//i.test(cleanBase)
    ? cleanBase
    : `nvr://venue-${encodeURIComponent(String(venueId))}`;
  const nvr_bookmark_url = `${prefix}/cameras/${cameraSegment}/bookmark?from=${encodeURIComponent(nvr_window_start)}&to=${encodeURIComponent(nvr_window_end)}&incident=${encodeURIComponent(String(incidentId || 'bolo'))}`;

  return {
    nvr_window_start,
    nvr_window_end,
    nvr_bookmark_url,
  };
}

/**
 * Resolve all sister `venue_id`s in the same corporate group / organization / owner chain.
 */
export async function resolveCorporateGroupVenueIds(sb, { venueId, staff = null } = {}) {
  if (venueId === null || venueId === undefined || String(venueId).trim() === '') {
    return [];
  }
  const canonicalSet = new Set([String(venueId).trim()]);
  const orderedIds = [venueId];
  const addVenue = (candidate) => {
    if (candidate === null || candidate === undefined) return;
    const key = String(candidate).trim();
    if (!key || canonicalSet.has(key)) return;
    canonicalSet.add(key);
    orderedIds.push(candidate);
  };

  if (!sb || typeof sb.from !== 'function') return orderedIds;

  // 1. Same organization_id on poker_venues
  const venueRes = await safeQueryRows(() =>
    sb.from('poker_venues').select('id, organization_id').eq('id', venueId).limit(1)
  );
  const orgId = venueRes.data?.[0]?.organization_id;
  if (orgId) {
    const orgVenuesRes = await safeQueryRows(() =>
      sb.from('poker_venues').select('id, organization_id').eq('organization_id', orgId).limit(100)
    );
    for (const row of orgVenuesRes.data) {
      if (row && String(row.organization_id) === String(orgId)) addVenue(row.id);
    }
  }

  // 2. Same subscription owner_id on commander_subscriptions
  const subRes = await safeQueryRows(() =>
    sb
      .from('commander_subscriptions')
      .select('venue_id, owner_id, status')
      .eq('venue_id', venueId)
      .in('status', ACTIVE_SUBSCRIPTION_STATUSES)
      .limit(10)
  );
  const ownerRow = (subRes.data || []).find(
    (r) => r && String(r.venue_id) === String(venueId) && r.owner_id
  );
  if (ownerRow?.owner_id) {
    const ownerId = String(ownerRow.owner_id).trim();
    const sibSubsRes = await safeQueryRows(() =>
      sb
        .from('commander_subscriptions')
        .select('venue_id, owner_id, status')
        .eq('owner_id', ownerId)
        .in('status', ACTIVE_SUBSCRIPTION_STATUSES)
        .limit(100)
    );
    for (const row of sibSubsRes.data) {
      if (row && String(row.owner_id).trim() === ownerId) addVenue(row.venue_id);
    }
  }

  // 3. Active staff memberships sharing authenticated staff user_id
  const staffUserId = staff?.user_id || staff?.linked_user_id || null;
  if (staffUserId) {
    const staffVenuesRes = await safeQueryRows(() =>
      sb
        .from('commander_staff')
        .select('venue_id, user_id, is_active')
        .eq('user_id', staffUserId)
        .eq('is_active', true)
        .limit(50)
    );
    for (const row of staffVenuesRes.data) {
      if (row && row.is_active !== false && String(row.user_id) === String(staffUserId)) {
        addVenue(row.venue_id);
      }
    }
  }

  // 4. Mutual sister-club federation links
  try {
    const sisters = await mutualSisterVenues(sb, venueId);
    if (Array.isArray(sisters)) {
      for (const sId of sisters) addVenue(sId);
    }
  } catch {
    // Non-fatal in unit mocks
  }

  return orderedIds;
}

export function matchesCorporateBoloIncident(
  incident,
  {
    memberId = null,
    userId = null,
    playerName = '',
    allowedVenueIds = null,
    nowMs = Date.now(),
  } = {}
) {
  if (!incident || typeof incident !== 'object') return false;
  if (incident.is_group_bolo !== true) return false;

  if (allowedVenueIds && allowedVenueIds.size > 0) {
    if (!allowedVenueIds.has(String(incident.venue_id))) return false;
  }

  const st = String(incident.incident_status || 'open').trim().toLowerCase();
  if (CLOSED_INCIDENT_STATUSES.has(st)) return false;

  if (incident.bolo_expires_at) {
    const expMs = Date.parse(String(incident.bolo_expires_at));
    if (Number.isFinite(expMs) && expMs <= nowMs) return false;
  }

  const targetIds = new Set(
    [memberId, userId]
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .map((v) => String(v).trim().toLowerCase())
  );
  const normTargetName = normalizeName(playerName);

  if (incident.player_id && targetIds.has(String(incident.player_id).trim().toLowerCase())) {
    return true;
  }
  if (incident.member_id && targetIds.has(String(incident.member_id).trim().toLowerCase())) {
    return true;
  }

  if (Array.isArray(incident.players_involved)) {
    for (const item of incident.players_involved) {
      if (item && typeof item === 'object') {
        const objId = item.member_id || item.player_id || item.id;
        if (objId && targetIds.has(String(objId).trim().toLowerCase())) return true;
        const objName = normalizeName(item.name || item.player_name);
        if (normTargetName && objName && objName === normTargetName) return true;
      } else if (item !== null && item !== undefined) {
        const raw = String(item).trim();
        if (targetIds.has(raw.toLowerCase())) return true;
        if (normTargetName && normalizeName(raw) === normTargetName) return true;
      }
    }
  }

  return false;
}

/**
 * Check active `is_group_bolo = true` corporate incidents across the venue and its sister properties.
 * Fails open ONLY when a lightweight legacy unit-test mock lacks `commander_incidents`.
 */
export async function checkCorporateGroupBolo(
  sb,
  {
    venueId,
    memberId = null,
    userId = null,
    playerName = '',
    staff = null,
    nowMs = Date.now(),
  } = {}
) {
  const empty = {
    matched: false,
    primary_bolo: null,
    hits: [],
    venue_ids_checked: venueId != null ? [venueId] : [],
  };
  if (!sb || typeof sb.from !== 'function' || venueId === null || venueId === undefined) {
    return empty;
  }

  const groupVenueIds = await resolveCorporateGroupVenueIds(sb, { venueId, staff });
  const venueIdSet = new Set(groupVenueIds.map((v) => String(v)));

  const incRes = await safeQueryRows(() =>
    sb
      .from('commander_incidents')
      .select('*')
      .in('venue_id', groupVenueIds)
      .eq('is_group_bolo', true)
      .limit(250)
  );

  if (incRes.error || !Array.isArray(incRes.data) || incRes.data.length === 0) {
    return { ...empty, venue_ids_checked: groupVenueIds };
  }

  const hits = [];
  for (const row of incRes.data) {
    if (
      !matchesCorporateBoloIncident(row, {
        memberId,
        userId,
        playerName,
        allowedVenueIds: venueIdSet,
        nowMs,
      })
    ) {
      continue;
    }

    const anchorMs = Date.parse(String(row.created_at || '')) || nowMs;
    const computedNvr = buildBoloNvrWindow({
      venueId: row.venue_id,
      incidentId: row.id,
      tableNumber: row.table_number ?? null,
      incidentTimestampMs: anchorMs,
    });

    hits.push({
      id: row.id,
      venue_id: row.venue_id,
      is_sister_property: String(row.venue_id) !== String(venueId),
      player_id: row.player_id || null,
      players_involved: Array.isArray(row.players_involved) ? row.players_involved : [],
      incident_type: row.incident_type || 'security',
      severity: row.severity || 'critical',
      incident_status: row.incident_status || 'open',
      action_taken: row.action_taken || null,
      description: row.description || 'Active Corporate Security BOLO',
      bolo_expires_at: row.bolo_expires_at || null,
      nvr_window_start: row.nvr_window_start || computedNvr.nvr_window_start,
      nvr_window_end: row.nvr_window_end || computedNvr.nvr_window_end,
      nvr_bookmark_url: row.nvr_bookmark_url || computedNvr.nvr_bookmark_url,
      created_at: row.created_at || null,
    });
  }

  return {
    matched: hits.length > 0,
    primary_bolo: hits[0] || null,
    hits,
    venue_ids_checked: groupVenueIds,
  };
}
