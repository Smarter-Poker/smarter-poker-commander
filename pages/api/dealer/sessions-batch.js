/**
 * Batch Dealer Table Sessions API
 * GET /api/commander/dealer/sessions-batch?tables=1,2,3&venue_id=X
 * 
 * Returns active sessions for MULTIPLE tables in a single query.
 * This eliminates the N+1 problem where table-tablets.js would fire
 * one /api/commander/dealer/sessions?table=X per active table.
 * 
 * Response: { success: true, data: { "1": [...sessions], "2": [...sessions] } }
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { resolveEffectiveMemberPhoto } from '../../../src/lib/commander/clubAccountLink';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('dealer/sessions-batch');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// Auth: STAFF - requires valid staff session scoped to venue
export default async function handler(req, res) {
  try {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!applyRateLimit(req, res, LIMITS.read)) return;

      if (req.method !== 'GET') {
          return res.status(405).json({ success: false, error: 'Method Not Allowed' });
      }

      const staff = await guardStaff(req, res);
      if (!staff) return;

      const { tables, venue_id } = req.query;
      const resolvedVenueId = venue_id || (staff && staff !== true ? staff.venue_id : null);

      if (!tables || !resolvedVenueId) {
          return res.status(400).json({ success: false, error: 'Tables And Venue ID Parameters Are Required' });
      }

      if (denyCrossVenue(res, staff, { venue_id: resolvedVenueId }, 'Table Sessions')) return;

      const tableNumbers = String(tables).split(',').map(t => parseInt(t.trim(), 10)).filter(n => Number.isInteger(n) && n > 0);
      if (tableNumbers.length === 0) {
          return res.status(400).json({ success: false, error: 'No Valid Table Numbers Provided' });
      }

      try {
          // Single query for ALL table sessions scoped to staff venue
          const { data: sessions, error } = await getSupabase()
              .from('commander_table_sessions')
              .select('*')
              .in('table_number', tableNumbers)
              .in('status', ['active', 'paused', 'meal_break'])
              .order('seat_number', { ascending: true })
              .eq('venue_id', resolvedVenueId);

          if (error) throw error;

          const now = new Date();

          // Batch-fetch member balances & avatars scoped to venue
          const memberIds = [...new Set((sessions || []).filter(s => s.member_id).map(s => s.member_id))];
          let memberMap = {};
          const profileAvatarByUserId = {};
          if (memberIds.length > 0) {
              const { data: members, error: membersErr } = await getSupabase()
                  .from('commander_members')
                  .select('id, user_id, photo_url, time_balance_minutes, membership_tier, membership_status, membership_expires')
                  .eq('venue_id', resolvedVenueId)
                  .in('id', memberIds);
              if (membersErr) throw membersErr;
              if (members) {
                  memberMap = Object.fromEntries(members.map(m => [m.id, m]));
                  const linkedUserIds = [...new Set(members.map(m => m.user_id).filter(Boolean))];
                  if (linkedUserIds.length > 0) {
                      try {
                          const { data: profiles, error: profilesErr } = await getSupabase()
                              .from('profiles')
                              .select('id, avatar_url')
                              .in('id', linkedUserIds.slice(0, 200));
                          if (profilesErr) {
                              console.warn('[sessions-batch] profile avatar lookup warning:', profilesErr.message || profilesErr);
                          } else {
                              for (const p of profiles || []) {
                                  if (p?.id && p?.avatar_url) profileAvatarByUserId[String(p.id)] = p.avatar_url;
                              }
                          }
                      } catch (profCatchErr) {
                          console.warn('[sessions-batch] profile avatar lookup warning:', profCatchErr?.message || profCatchErr);
                      }
                  }
              }
          }

          // Batch-fetch table modes to identify tournament tables
          let tournamentTableNums = new Set();
          if (tableNumbers.length > 0) {
              const { data: tableModes, error: tablesErr } = await getSupabase()
                  .from('commander_tables')
                  .select('table_number, mode, table_purpose')
                  .eq('venue_id', resolvedVenueId)
                  .in('table_number', tableNumbers);
              if (tablesErr) throw tablesErr;
              (tableModes || []).forEach(t => {
                  if (t.mode === 'tournament' || t.table_purpose === 'tournament') {
                      tournamentTableNums.add(t.table_number);
                  }
              });
          }

          // Group sessions by table_number with enriched data
          const result = {};
          tableNumbers.forEach(num => { result[num] = []; });

          (sessions || []).forEach(s => {
              const isTournament = tournamentTableNums.has(s.table_number);
              const totalAllocatedSeconds = ((s.time_allocated_minutes || 0) + (s.time_added_minutes || 0)) * 60;
              // Billing freezes while paused/on meal break: subtract accumulated paused
              // minutes plus any still-open paused span from wall-clock elapsed time.
              const pausedSeconds = (s.total_paused_minutes || 0) * 60
                  + (s.paused_at ? Math.max(0, Math.floor((now - new Date(s.paused_at)) / 1000)) : 0);
              const elapsedSeconds = Math.max(0, Math.floor((now - new Date(s.started_at)) / 1000) - pausedSeconds);
              const timeRemaining = isTournament ? null : Math.max(0, totalAllocatedSeconds - elapsedSeconds);
              const member = memberMap[s.member_id] || null;
              const linkedAvatar = member?.user_id ? profileAvatarByUserId[String(member.user_id)] || null : null;
              const resolvedAvatar = resolveEffectiveMemberPhoto(linkedAvatar, member?.photo_url || null) || null;

              const enriched = {
                  session_id: s.id,
                  member_id: s.member_id,
                  player_name: s.player_name,
                  avatar_url: resolvedAvatar,
                  table_number: s.table_number,
                  seat_number: s.seat_number,
                  status: s.status || 'active',
                  session_status: s.status || 'active',
                  paused_at: s.paused_at || null,
                  total_paused_minutes: s.total_paused_minutes || 0,
                  membership_tier: member?.membership_tier || s.membership_tier,
                  membership_status: member?.membership_status || null,
                  membership_expires: member?.membership_expires || null,
                  member_number: s.member_number,
                  time_allocated_minutes: s.time_allocated_minutes,
                  time_added_minutes: s.time_added_minutes,
                  time_balance_minutes: member?.time_balance_minutes || 0,
                  missed_blinds: s.missed_blinds || 0,
                  started_at: s.started_at,
                  is_tournament: isTournament,
                  time_remaining: timeRemaining,
                  is_low: isTournament ? false : (timeRemaining <= 900 && timeRemaining > 0),
                  is_critical: isTournament ? false : (timeRemaining <= 300 && timeRemaining > 0),
                  is_expired: isTournament ? false : (timeRemaining <= 0)
              };

              if (!result[s.table_number]) result[s.table_number] = [];
              result[s.table_number].push(enriched);
          });

          return res.status(200).json({ success: true, data: result });
      } catch (err) {
          try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
          console.error('[dealer/sessions-batch] Batch dealer sessions error:', err);
          return res.status(500).json({ success: false, error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
