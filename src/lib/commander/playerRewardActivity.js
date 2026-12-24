/**
 * Player points activity (Phase 4, 2026-12-14).
 *
 * The read-only "how my balance was built" list for Check My Rewards and the
 * kiosk rewards view: recent play sessions, tournament entries, bonus point
 * adjustments (automatic bonuses included) and rewards store redemptions.
 *
 * Callers must have verified the player first (card secret or linked
 * account). The rows are always scoped to that one member at that one club,
 * and no staff identity leaves this module: adjustments are labelled by their
 * source key, never by their free-text reason (a referral reason names the
 * referred member) or by who entered them.
 */

export const ACTIVITY_LIMIT = 15;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Source key to a fixed dictionary key (see playerRewardsI18n). */
export function adjustmentLabelKey(source) {
  const s = String(source || '');
  if (s.startsWith('auto:session:')) return 'bonusPlay';
  if (s.startsWith('auto:streak:')) return 'bonusStreak';
  if (s.startsWith('auto:referral:')) return 'bonusReferral';
  if (s.startsWith('auto:birthday:')) return 'bonusBirthday';
  if (s === 'status_match') return 'bonusStatusMatch';
  if (s === 'csv_import') return 'bonusTransfer';
  if (s === 'promo_bonus') return 'bonusPromo';
  if (s === 'correction') return 'bonusCorrection';
  return 'bonusManager';
}

/** Active play hours of one ended session, rounded to 0.1 (null while still open). */
export function sessionHours(row, maxSessionHours = 24) {
  if (!row || !row.started_at) return null;
  if (!['ended', 'expired'].includes(String(row.status || '')) || !row.ended_at) return null;
  const start = Date.parse(row.started_at);
  const end = Date.parse(row.ended_at);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  let minutes = (end - start) / 60000 - Math.max(0, Number(row.total_paused_minutes) || 0);
  if (Number.isFinite(Number(row.duration_minutes)) && row.duration_minutes !== null) {
    minutes = Math.min(minutes, Number(row.duration_minutes));
  }
  const cap = Math.max(1, Number(maxSessionHours) || 24) * 60;
  minutes = Math.max(0, Math.min(minutes, cap));
  return Math.round((minutes / 60) * 10) / 10;
}

/**
 * Merge the four sources into one newest-first list. Pure: tested directly.
 * @returns {Array<{ id: string, kind: 'session'|'tournament'|'bonus'|'redemption', at: string, hours?: number|null, points?: number, label_key?: string, label?: string, in_progress?: boolean, voided?: boolean }>}
 */
export function buildRewardActivity({ sessions = [], entries = [], adjustments = [], redemptions = [], pointsPerTournament = 0, maxSessionHours = 24, limit = ACTIVITY_LIMIT } = {}) {
  const items = [];
  for (const s of sessions || []) {
    if (!s?.id || !s.started_at) continue;
    const hours = sessionHours(s, maxSessionHours);
    items.push({ id: `s-${s.id}`, kind: 'session', at: s.started_at, hours, in_progress: hours === null });
  }
  for (const e of entries || []) {
    if (!e?.id) continue;
    const status = String(e.status || 'registered');
    if (e.cancelled_at || ['cancelled', 'refunded', 'voided'].includes(status)) continue;
    const t = e.commander_tournaments || {};
    if (String(t.status || '') === 'cancelled') continue;
    const at = e.registered_at || e.created_at;
    if (!at) continue;
    items.push({ id: `t-${e.id}`, kind: 'tournament', at, label: String(t.name || '').slice(0, 80), points: Math.max(0, Number(pointsPerTournament) || 0) });
  }
  for (const a of adjustments || []) {
    const points = Number(a?.points_delta) || 0;
    if (!a?.id || !a.created_at || points === 0) continue;
    items.push({ id: `b-${a.id}`, kind: 'bonus', at: a.created_at, points, label_key: adjustmentLabelKey(a.source) });
  }
  for (const r of redemptions || []) {
    if (!r?.id || !r.created_at) continue;
    items.push({ id: `r-${r.id}`, kind: 'redemption', at: r.created_at, label: String(r.item_name || '').slice(0, 80), points: -Math.abs(Number(r.cost_points) || 0), voided: Boolean(r.voided_at) });
  }
  items.sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
  return items.slice(0, Math.max(1, Number(limit) || ACTIVITY_LIMIT));
}

/**
 * Read the verified member's recent activity at this club with a service-role
 * client. Returns `{ items, unavailable }`; a source that fails is named in
 * `unavailable` and left out rather than failing the whole lookup.
 */
export async function loadPlayerRewardActivity(db, { venueId, member, pointsPerTournament = 0, maxSessionHours = 24 }) {
  const vid = Number(venueId);
  if (!db || !Number.isSafeInteger(vid) || vid <= 0 || !member || !UUID.test(String(member.id || ''))) {
    return { items: [], unavailable: [] };
  }
  const memberId = String(member.id);
  const playerIds = [memberId];
  if (member.user_id && UUID.test(String(member.user_id))) playerIds.push(String(member.user_id));
  const n = ACTIVITY_LIMIT;
  // Activity is secondary to the balance: a source that throws is reported as
  // unavailable instead of failing the player's rewards lookup.
  const safe = async (build) => {
    try { return await build(); } catch (error) { return { data: null, error }; }
  };
  const [sessions, entries, adjustments, redemptions] = await Promise.all([
    safe(() => db.from('commander_table_sessions')
      .select('id, status, started_at, ended_at, duration_minutes, total_paused_minutes')
      .eq('venue_id', vid).eq('member_id', memberId)
      .order('started_at', { ascending: false }).limit(n)),
    safe(() => db.from('commander_tournament_entries')
      .select('id, status, cancelled_at, registered_at, created_at, commander_tournaments!inner(name, venue_id, status)')
      .eq('commander_tournaments.venue_id', vid)
      .or(`player_id.in.(${playerIds.join(',')}),metadata->>member_id.eq.${memberId}`)
      .order('created_at', { ascending: false }).limit(n)),
    safe(() => db.from('commander_reward_point_adjustments')
      .select('id, points_delta, source, created_at')
      .eq('venue_id', vid).eq('member_id', memberId)
      .order('created_at', { ascending: false }).limit(n)),
    safe(() => db.from('commander_reward_redemptions')
      .select('id, item_name, cost_points, created_at, voided_at')
      .eq('venue_id', vid).eq('member_id', memberId)
      .order('created_at', { ascending: false }).limit(n)),
  ]);
  const unavailable = [['sessions', sessions], ['tournaments', entries], ['bonuses', adjustments], ['redemptions', redemptions]]
    .filter(([, r]) => r?.error).map(([name]) => name);
  const items = buildRewardActivity({
    sessions: sessions?.error ? [] : sessions?.data,
    entries: entries?.error ? [] : entries?.data,
    adjustments: adjustments?.error ? [] : adjustments?.data,
    redemptions: redemptions?.error ? [] : redemptions?.data,
    pointsPerTournament,
    maxSessionHours,
  });
  return { items, unavailable };
}
