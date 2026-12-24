/**
 * Member Hours API
 * GET /api/commander/members/hours?venue_id=...
 * 
 * Aggregates total hours played per member from commander_player_sessions.
 * Falls back to the member's recorded total_hours_played, then to
 * total_visits * an estimated average session length, if no sessions exist.
 * Returns ranked list of members by total play time.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaffOrTvRead } from '../../../src/lib/commander/deviceCredential';
import { tvHoursRow, tvRoster, tvRosterPicks } from '../../../src/lib/commander/tvLeaderboardRead';
import { readAllPages } from '../../../src/lib/commander/pagedRead';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { attachPlayerPhotos } from '../../../src/lib/commander/playerPhotos';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('members/hours');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF, or a paired TV of this room (trimmed rows for its Leaderboard: tvLeaderboardRead.js).
// 2026-08-20 audit fix: this route is GET-only and used guardWriteStaff, which
// returns `true` for GET without verifying anything - the member hours ranking
// (legal names, member numbers, photos, visit history) was public for any
// venue_id. venue_id is now also checked against the caller's staff session.
export default async function handler(req, res) {
  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

      const _g = await guardStaffOrTvRead(req, res, getSupabase); if (!_g) return;

      res.setHeader('Cache-Control', 'private, no-store');

      if (req.method !== 'GET') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      const { venue_id, period = 'all', limit = 50 } = req.query;
      if (!venue_id) {
          return res.status(400).json({ success: false, error: 'Venue ID Is Required' });
      }

      if (denyCrossVenue(res, _g, { venue_id }, 'Member Hours')) return;

      try {
          // ── 1. Try commander_player_sessions first ──
          // 2026-07-25 audit fix: column is check_in_at (check_in_time does not exist),
          // and the .limit(100) cap silently truncated the hours aggregation.
          let sessionQuery = getSupabase()
              .from('commander_player_sessions')
              .select('player_id, total_time_minutes, check_in_at, status')
              .eq('venue_id', venue_id)
              .eq('status', 'completed')

          // Apply period filter
          if (period !== 'all') {
              const now = new Date();
              let startDate;
              if (period === 'today') {
                  startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
              } else if (period === 'week') {
                  startDate = new Date(now); startDate.setDate(startDate.getDate() - 7);
              } else if (period === 'month') {
                  startDate = new Date(now.getFullYear(), now.getMonth(), 1);
              } else if (period === 'year') {
                  startDate = new Date(now.getFullYear(), 0, 1);
              }
              if (startDate) {
                  // 2026-07-25 audit fix: check_in_at is the real column name.
                  sessionQuery = sessionQuery.gte('check_in_at', startDate.toISOString());
              }
          }

          const { data: sessions, error: sessError } = await sessionQuery;

          // Aggregate by player
          const playerHours = {};
          if (!sessError && sessions && sessions.length > 0) {
              sessions.forEach(s => {
                  if (!s.player_id) return;
                  if (!playerHours[s.player_id]) {
                      playerHours[s.player_id] = { totalMinutes: 0, sessionCount: 0 };
                  }
                  playerHours[s.player_id].totalMinutes += (s.total_time_minutes || 0);
                  playerHours[s.player_id].sessionCount++;
              });
          }

          // ── 2. Enrich with member data ──
          // 2026-07-28 audit fix: commander_members has no visit_count or
          // last_checkin column. The real columns are total_visits, last_visit and
          // total_hours_played. PostgREST rejected the whole select with 42703, so
          // `members` came back null and this report always rendered empty.
          // The error is now surfaced instead of being silently swallowed.
          const { data: members, error: memberError } = await getSupabase()
              .from('commander_members')
              .select('id, first_name, last_name, member_number, photo_url, total_visits, total_hours_played, last_visit, membership_tier, created_at')
              .eq('venue_id', venue_id)
              .eq('membership_status', 'active')
              .order('total_visits', { ascending: false })
              .limit(Math.min(parseInt(limit) || 50, 500));
          if (memberError) throw memberError;

          // ── 3. Build ranked list ──
          const ranked = (members || []).map(m => {
              const sess = playerHours[m.id] || null;
              // Prefer real per-session data. Otherwise use the member's recorded
              // total_hours_played (a real, directly-measured column), and only
              // fall back to the visits * 3hr estimate when neither exists.
              const recordedMinutes = Math.round((parseFloat(m.total_hours_played) || 0) * 60);
              const hoursSource = sess ? 'sessions' : (recordedMinutes > 0 ? 'member_total' : 'visit_estimate');
              const totalMinutes = sess
                  ? sess.totalMinutes
                  : (recordedMinutes > 0 ? recordedMinutes : (m.total_visits || 0) * 180); // 3hr avg estimate
              const sessionCount = sess ? sess.sessionCount : (m.total_visits || 0);
              const totalHours = Math.round((totalMinutes / 60) * 10) / 10; // 1 decimal

              return {
                  member_id: m.id,
                  first_name: m.first_name,
                  last_name: m.last_name,
                  member_number: m.member_number,
                  photo_url: m.photo_url,
                  membership_tier: m.membership_tier,
                  visit_count: m.total_visits || 0,
                  last_checkin: m.last_visit,
                  created_at: m.created_at,
                  total_hours: totalHours,
                  total_minutes: totalMinutes,
                  session_count: sessionCount,
                  has_session_data: !!sess,
                  hours_source: hoursSource,
              };
          })
              .filter(m => m.total_hours > 0 || m.visit_count > 0)
              .sort((a, b) => b.total_hours - a.total_hours)
              .map((m, i) => ({ ...m, rank: i + 1 }));

          if (_g.isTvDevice) {
              // The staff roster stays a staff read: the TV gets only the members on its visit boards.
              const { rows } = await readAllPages(() => getSupabase()
                  .from('commander_members')
                  .select('id, first_name, last_name, photo_url, total_visits, last_visit, membership_tier, membership_status, created_at')
                  .eq('venue_id', venue_id)
                  .eq('membership_status', 'active'), { maxRows: 50000 });
              // The picture staff see (linked Smarter.Poker photo first) travels as photo_url; ids stay here.
              const withPhoto = async (list) => (await attachPlayerPhotos(getSupabase(), list, { limit: 40, outKey: 'effective_photo_url' }))
                  .map(m => ({ ...m, photo_url: m.effective_photo_url || m.photo_url }));
              const nowMs = Date.now();
              const picks = await withPhoto(tvRosterPicks(rows, nowMs).map(m => ({ ...m, member_id: m.id })));
              return res.status(200).json({ success: true, data: {
                  players: (await withPhoto(ranked.slice(0, 15))).map(tvHoursRow), total: ranked.length, period,
                  has_session_data: ranked.some(r => r.has_session_data), ...tvRoster(rows, nowMs, picks),
              } });
          }

          return res.status(200).json({
              success: true,
              data: {
                  // effective_photo_url: linked Smarter.Poker photo first, then the club photo.
                  players: await attachPlayerPhotos(getSupabase(), ranked.slice(0, parseInt(limit)), { limit: 50, outKey: 'effective_photo_url' }),
                  total: ranked.length,
                  period,
                  has_session_data: ranked.some(r => r.has_session_data),
              }
          });

      } catch (err) {
          console.warn('[Hours API] Error:', err);
          // If commander_player_sessions is unavailable, fall back to the member's
          // own recorded totals. 2026-07-28 audit fix: same visit_count/last_checkin
          // drift as above - real columns are total_visits / last_visit /
          // total_hours_played.
          try {
              const { data: members, error: membersErr } = await getSupabase()
                  .from('commander_members')
                  .select('id, first_name, last_name, member_number, photo_url, total_visits, total_hours_played, last_visit, membership_tier, created_at')
                  .eq('venue_id', venue_id)
                  .eq('membership_status', 'active')
                  .gt('total_visits', 0)
                  .order('total_visits', { ascending: false })
                  .limit(Math.min(parseInt(limit) || 50, 500));
              if (membersErr) throw membersErr;

              const ranked = (members || []).map((m, i) => {
                  const recordedHours = parseFloat(m.total_hours_played) || 0;
                  const totalHours = recordedHours > 0
                      ? Math.round(recordedHours * 10) / 10
                      : Math.round(((m.total_visits || 0) * 3) * 10) / 10;
                  return {
                      member_id: m.id,
                      first_name: m.first_name,
                      last_name: m.last_name,
                      member_number: m.member_number,
                      photo_url: m.photo_url,
                      membership_tier: m.membership_tier,
                      visit_count: m.total_visits || 0,
                      last_checkin: m.last_visit,
                      total_hours: totalHours,
                      total_minutes: Math.round(totalHours * 60),
                      session_count: m.total_visits || 0,
                      has_session_data: false,
                      hours_source: recordedHours > 0 ? 'member_total' : 'visit_estimate',
                      rank: i + 1,
                  };
              });

              return res.status(200).json({
                  success: true,
                  data: { players: _g.isTvDevice ? ranked.slice(0, 15).map(tvHoursRow) : ranked, total: ranked.length, period, has_session_data: false }
              });
          } catch (fallbackErr) {
              return res.status(500).json({ success: false, error: 'Failed To Fetch Hours Data' });
          }
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
