/**
 * Same-Owner Multi-Club Security & Trespass Watchlist Alert (#22)
 *
 * Strictly Tenant-Isolated Watchlist:
 *  1. Resolves `owner_id` of `venueId` from `commander_subscriptions`
 *     (`status IN ('active', 'trialing', 'past_due')`).
 *  2. Queries ONLY sibling `venue_id`s belonging to that EXACT SAME `owner_id`.
 *     Fails closed with ZERO cross-tenant queries or leakage if `owner_id` is
 *     absent, unreadable, or owns only 1 venue!
 *  3. Matches:
 *     - `membership_status = 'banned'` on `commander_members` across sibling venues
 *       (exact `user_id`, exact `firstName + lastName + dob`, normalized `phone`, or exact full name)
 *     - `severity IN ('high', 'critical')` trespass/ban `commander_incidents` across sibling venues
 */

const ACTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'];
const HIGH_SEVERITY_INCIDENTS = ['high', 'critical'];

function normalizeName(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizePhoneDigits(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length >= 10 ? digits : '';
}

function normalizeDobKey(value) {
  const s = String(value || '').trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : '';
}

async function safeRows(buildQuery) {
  try {
    const q = buildQuery();
    if (!q || typeof q.then !== 'function') return { data: [], error: null };
    const res = await q.then((r) => r, (error) => ({ data: [], error }));
    if (res?.error) return { data: [], error: res.error };
    return { data: Array.isArray(res?.data) ? res.data : (res?.data ? [res.data] : []), error: null };
  } catch (error) {
    return { data: [], error };
  }
}

/**
 * Check whether an incoming player/member is banned or flagged in high/critical
 * trespass incidents at any sibling venue owned by the EXACT SAME `owner_id`.
 *
 * @param {object} supabase
 * @param {{
 *   venueId: number|string,
 *   firstName?: string,
 *   lastName?: string,
 *   dob?: string|null,
 *   phone?: string|null,
 *   userId?: string|null,
 * }} params
 */
export async function checkSameOwnerChainSecurityWatchlist(
  supabase,
  { venueId, firstName = '', lastName = '', dob = null, phone = null, userId = null } = {},
) {
  const emptyResult = {
    flagged: false,
    requires_hard_override: false,
    sibling_venues_checked: 0,
    alerts: [],
  };

  if (!supabase || typeof supabase.from !== 'function' || venueId === null || venueId === undefined || venueId === '') {
    return emptyResult;
  }

  const normFirst = normalizeName(firstName);
  const normLast = normalizeName(lastName);
  const normFull = [normFirst, normLast].filter(Boolean).join(' ');
  const normDob = normalizeDobKey(dob);
  const normPhone = normalizePhoneDigits(phone);
  const cleanUserId = userId && String(userId).trim() ? String(userId).trim() : '';

  if (!cleanUserId && !normFull && !normPhone) {
    return emptyResult;
  }

  // Step 1: Resolve owner_id of current venueId from commander_subscriptions
  const currentSubRes = await safeRows(() => {
    let q = supabase
      .from('commander_subscriptions')
      .select('venue_id, owner_id, status')
      .eq('venue_id', venueId)
      .in('status', ACTIVE_SUBSCRIPTION_STATUSES);
    if (typeof q?.limit === 'function') q = q.limit(10);
    return q;
  });

  const validCurrentSub = (currentSubRes.data || []).find(
    (row) =>
      row
      && String(row.venue_id) === String(venueId)
      && row.owner_id
      && String(row.owner_id).trim() !== ''
      && ACTIVE_SUBSCRIPTION_STATUSES.includes(String(row.status || '').toLowerCase()),
  );

  const ownerId = validCurrentSub ? String(validCurrentSub.owner_id).trim() : '';
  if (!ownerId) {
    // Strictly fail closed: zero cross-venue queries when owner_id is absent!
    return emptyResult;
  }

  // Step 2: Resolve ONLY sibling venues owned by the EXACT SAME owner_id
  const siblingSubsRes = await safeRows(() => {
    let q = supabase
      .from('commander_subscriptions')
      .select('venue_id, owner_id, status')
      .eq('owner_id', ownerId)
      .in('status', ACTIVE_SUBSCRIPTION_STATUSES);
    if (typeof q?.limit === 'function') q = q.limit(100);
    return q;
  });

  // Defense-in-depth JS filter verifying exact owner_id match and excluding current venueId
  const siblingVenueIds = [
    ...new Set(
      (siblingSubsRes.data || [])
        .filter(
          (row) =>
            row
            && String(row.owner_id).trim() === ownerId
            && row.venue_id !== null
            && row.venue_id !== undefined
            && String(row.venue_id) !== String(venueId)
            && ACTIVE_SUBSCRIPTION_STATUSES.includes(String(row.status || '').toLowerCase()),
        )
        .map((row) => row.venue_id),
    ),
  ];

  if (siblingVenueIds.length === 0) {
    return emptyResult;
  }

  const siblingIdSet = new Set(siblingVenueIds.map((v) => String(v)));

  // Step 3: Query banned members & high/critical incidents strictly within siblingVenueIds
  const [bannedMembersRes, incidentsRes, venuesRes] = await Promise.all([
    safeRows(() => {
      let q = supabase
        .from('commander_members')
        .select('id, venue_id, user_id, first_name, last_name, date_of_birth, phone, membership_status, notes, updated_at')
        .in('venue_id', siblingVenueIds)
        .eq('membership_status', 'banned');
      if (typeof q?.limit === 'function') q = q.limit(500);
      return q;
    }),
    safeRows(() => {
      let q = supabase
        .from('commander_incidents')
        .select('id, venue_id, player_id, players_involved, incident_type, severity, action_taken, description, created_at')
        .in('venue_id', siblingVenueIds)
        .in('severity', HIGH_SEVERITY_INCIDENTS);
      if (typeof q?.limit === 'function') q = q.limit(500);
      return q;
    }),
    safeRows(() => {
      let q = supabase
        .from('poker_venues')
        .select('id, name, city, state')
        .in('id', siblingVenueIds);
      if (typeof q?.limit === 'function') q = q.limit(100);
      return q;
    }),
  ]);

  const venueNameById = new Map();
  for (const v of venuesRes.data || []) {
    if (v?.id != null && siblingIdSet.has(String(v.id))) {
      venueNameById.set(String(v.id), v.name || `Club #${v.id}`);
    }
  }

  const alerts = [];
  let requiresHardOverride = false;

  // Match sibling banned members
  for (const m of bannedMembersRes.data || []) {
    if (!m || !siblingIdSet.has(String(m.venue_id))) continue;
    if (String(m.membership_status || '').toLowerCase() !== 'banned') continue;

    const mUserId = m.user_id && String(m.user_id).trim() ? String(m.user_id).trim() : '';
    const mFirst = normalizeName(m.first_name);
    const mLast = normalizeName(m.last_name);
    const mDob = normalizeDobKey(m.date_of_birth);
    const mPhone = normalizePhoneDigits(m.phone);

    const exactUserIdMatch = Boolean(cleanUserId && mUserId && cleanUserId === mUserId);
    const exactNameMatch = Boolean(normFirst && normLast && mFirst === normFirst && mLast === normLast);
    const exactNameAndDobMatch = Boolean(exactNameMatch && normDob && mDob && normDob === mDob);
    const phoneMatch = Boolean(normPhone && mPhone && normPhone === mPhone);
    const advisoryNameOnlyMatch = Boolean(exactNameMatch && (!normDob || !mDob));

    if (!exactUserIdMatch && !exactNameAndDobMatch && !phoneMatch && !advisoryNameOnlyMatch) {
      continue;
    }

    const matchBasis = exactUserIdMatch
      ? 'exact_user_id'
      : exactNameAndDobMatch
        ? 'exact_name_and_dob'
        : phoneMatch
          ? 'phone_match'
          : 'name_match';

    const isExactBan = exactUserIdMatch || exactNameAndDobMatch;
    if (isExactBan) requiresHardOverride = true;

    const siblingName = venueNameById.get(String(m.venue_id)) || `Sibling Venue #${m.venue_id}`;
    alerts.push({
      alert_type: 'sibling_club_ban',
      severity: 'critical',
      exact_ban_match: isExactBan,
      match_basis: matchBasis,
      sibling_venue_id: m.venue_id,
      sibling_venue_name: siblingName,
      source_record_id: m.id,
      player_name: [m.first_name, m.last_name].filter(Boolean).join(' ').trim() || 'Banned Member',
      summary: `Banned At Same-Owner Property (${siblingName})`,
      recorded_at: m.updated_at || null,
    });
  }

  // Match sibling critical/high trespass or ban incidents
  for (const inc of incidentsRes.data || []) {
    if (!inc || !siblingIdSet.has(String(inc.venue_id))) continue;
    const sev = String(inc.severity || '').toLowerCase();
    if (!HIGH_SEVERITY_INCIDENTS.includes(sev)) continue;

    const actionText = String(inc.action_taken || '').toLowerCase();
    const descText = String(inc.description || '').toLowerCase();
    const typeText = String(inc.incident_type || '').toLowerCase();
    const isTrespassOrBan =
      /ban|trespass|escort|exclusion|eject|police|assault|theft|cheat|collusion/i.test(actionText)
      || /ban|trespass|escort|exclusion|eject|police|assault|theft|cheat|collusion/i.test(descText)
      || typeText === 'security'
      || typeText === 'safety'
      || sev === 'critical';

    if (!isTrespassOrBan) continue;

    const incPlayerId = inc.player_id && String(inc.player_id).trim() ? String(inc.player_id).trim() : '';
    const involvedNames = Array.isArray(inc.players_involved)
      ? inc.players_involved.map((n) => normalizeName(n)).filter(Boolean)
      : [];

    const matchedById = Boolean(cleanUserId && incPlayerId && cleanUserId === incPlayerId);
    const matchedByName = Boolean(normFull && involvedNames.some((n) => n === normFull));

    if (!matchedById && !matchedByName) continue;

    const siblingName = venueNameById.get(String(inc.venue_id)) || `Sibling Venue #${inc.venue_id}`;
    alerts.push({
      alert_type: 'sibling_security_incident',
      severity: sev,
      exact_ban_match: false,
      match_basis: matchedById ? 'exact_player_id' : 'players_involved_name',
      sibling_venue_id: inc.venue_id,
      sibling_venue_name: siblingName,
      source_record_id: inc.id,
      action_taken: inc.action_taken || null,
      summary: `High-Severity Trespass / Security Incident At ${siblingName}${inc.action_taken ? ` (${inc.action_taken})` : ''}`,
      recorded_at: inc.created_at || null,
    });
  }

  return {
    flagged: alerts.length > 0,
    requires_hard_override: requiresHardOverride,
    sibling_venues_checked: siblingVenueIds.length,
    alerts,
  };
}

export default {
  checkSameOwnerChainSecurityWatchlist,
};
